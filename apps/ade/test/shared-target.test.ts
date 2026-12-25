import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The shared target is a plain build script without type declarations.
import { cargoEnvironment, sharedTargetDir } from "../scripts/shared-target.mjs";
// @ts-expect-error The test run's folder is a plain script without type declarations.
import { testTemporaryDirectory } from "../../../scripts/quality/lib/test-run-directory.mjs";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A checkout with one commit and a linked worktree beside it, as a conversation has. */
function checkout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lervo-shared-target-")));
  directories.push(base);
  const main = join(base, "main");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "ignore" });
  execFileSync("git", ["init", "-q", main]);
  git(
    main,
    "-c",
    "user.email=a@b.c",
    "-c",
    "user.name=A",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  git(main, "worktree", "add", "-q", join(base, "linked"));
  return { main, linked: join(base, "linked") };
}

describe("the shared Rust build cache", () => {
  it("builds every linked worktree into one directory of the checkout's shared Git directory", () => {
    const { main, linked } = checkout();
    expect(sharedTargetDir(linked, {})).toBe(join(main, ".git", "lervo-cargo-target", "ade"));
    expect(cargoEnvironment(linked, { PATH: "/bin" })).toEqual({
      PATH: "/bin",
      CARGO_TARGET_DIR: join(main, ".git", "lervo-cargo-target", "ade"),
    });
  });

  it("leaves the main checkout and a target already set as they are", () => {
    const { main, linked } = checkout();
    expect(sharedTargetDir(main, {})).toBeUndefined();
    expect(cargoEnvironment(main, { PATH: "/bin" })).toEqual({ PATH: "/bin" });
    expect(sharedTargetDir(linked, { CARGO_TARGET_DIR: "/cache" })).toBe("/cache");
  });

  it("runs its command and passes on its exit code from a path with a space or through a link", () => {
    const base = mkdtempSync(join(tmpdir(), "lervo shared target "));
    directories.push(base);
    const scripts = join(import.meta.dirname, "..", "scripts");
    mkdirSync(join(base, "with space"));
    symlinkSync(scripts, join(base, "with space", "scripts"));
    const runner = join(base, "with space", "scripts", "with-shared-target.mjs");
    // A cache of the test's own: the checkout's is locked for as long as any worktree builds in it.
    const env = { ...process.env, CARGO_TARGET_DIR: join(base, "target") };
    const exit = (command: string) =>
      spawnSync(process.execPath, [runner, command], { env }).status;
    expect(exit("false")).toBe(1);
    expect(exit("true")).toBe(0);
    expect(spawnSync(process.execPath, [runner]).status).toBe(2);
  });

  it("gives cargo test a temporary folder that ends with it, a failed one too, and no other command", () => {
    // Where test runs keep their folders: on macOS a run does not use the user's own temporary
    // directory (ADR-0602), so a folder under that one would not be the folder's parent.
    const base = mkdtempSync(join(testTemporaryDirectory(), "lervo-shared-target-"));
    directories.push(base);
    const temporary = join(base, "temporary");
    mkdirSync(temporary);
    // Stands in for Cargo: leaves a file in the temporary folder, names the folder, and fails.
    const cargo = join(base, "cargo");
    writeFileSync(cargo, `#!/bin/sh\necho left > "$TMPDIR/left"\necho "$TMPDIR"\nexit 101\n`);
    chmodSync(cargo, 0o755);
    const runner = join(import.meta.dirname, "..", "scripts", "with-shared-target.mjs");
    const env = { ...process.env, CARGO_TARGET_DIR: join(base, "target"), TMPDIR: temporary };
    const run = (...args: string[]) => {
      const ended = spawnSync(process.execPath, [runner, cargo, ...args], {
        env,
        encoding: "utf8",
      });
      return { status: ended.status, folder: ended.stdout.trim().split("\n").at(-1) };
    };
    for (const args of [
      ["test", "--workspace"],
      ["+stable", "test"],
    ]) {
      const { status, folder } = run(...args);
      expect(status).toBe(101);
      expect(folder).toMatch(new RegExp(`^${temporary}/lervo-test-run-\\d+-`, "u"));
      expect(readdirSync(temporary)).toEqual([]);
    }
    expect(run("build")).toEqual({ status: 101, folder: temporary });
    expect(readdirSync(temporary)).toEqual(["left"]);
  });
});
