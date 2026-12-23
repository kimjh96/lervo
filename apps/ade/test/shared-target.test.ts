import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The shared target is a plain build script without type declarations.
import { cargoEnvironment, sharedTargetDir } from "../scripts/shared-target.mjs";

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
});
