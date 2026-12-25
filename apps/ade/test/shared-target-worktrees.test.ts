import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

/** The source of the library crate, which says which worktree it is from. */
const library = (name: string) =>
  `pub fn name() -> &'static str { "${name}" }\n` +
  `pub fn folder() -> &'static str { env!("CARGO_MANIFEST_DIR") }\n`;

/** Two linked worktrees of one Rust workspace, whose library crates differ, and their shared cache. */
function worktrees() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lervo-shared-worktrees-")));
  directories.push(base);
  const main = join(base, "main");
  for (const crate of ["named", "says"]) mkdirSync(join(main, crate, "src"), { recursive: true });
  cpSync(join(import.meta.dirname, "..", "scripts"), join(main, "scripts"), { recursive: true });
  const manifest = (crate: string, rest = "") =>
    `[package]\nname = "own-${crate}"\nversion = "0.1.0"\nedition = "2021"\n${rest}`;
  const files = {
    "Cargo.toml": `[workspace]\nresolver = "2"\nmembers = ["named", "says"]\n`,
    "named/Cargo.toml": manifest("named"),
    "named/src/lib.rs": library("main"),
    "says/Cargo.toml": manifest("says", `[dependencies]\nown-named = { path = "../named" }\n`),
    "says/src/main.rs": `fn main() { println!("{} {}", own_named::name(), own_named::folder()); }\n`,
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(main, path), text);
  git(base, "init", "-q", main);
  git(main, "add", "-A");
  git(main, "-c", "user.email=a@b.c", "-c", "user.name=A", "commit", "-q", "-m", "x");
  const linked = (name: string) => {
    const folder = join(base, name);
    git(main, "worktree", "add", "-q", folder);
    writeFileSync(join(folder, "named/src/lib.rs"), library(name));
    return folder;
  };
  return {
    first: linked("first"),
    second: linked("second"),
    cache: join(main, ".git", "lervo-cargo-target", "ade"),
  };
}

/** The environment of a command that no other one started, with `more` set. */
function environment(more: Record<string, string> = {}) {
  const { CARGO_TARGET_DIR: _, LERVO_SHARED_TARGET_HELD: __, ...env } = process.env;
  return { ...env, ...more };
}

const wrapperOf = (folder: string) => join(folder, "scripts/with-shared-target.mjs");

/** Runs `command` from `folder` through its wrapper, as a package script does. */
const run = (folder: string, ...command: string[]) => runWith({}, folder, ...command);
const runWith = (more: Record<string, string>, folder: string, ...command: string[]) =>
  spawnSync(process.execPath, [wrapperOf(folder), ...command], {
    cwd: folder,
    env: environment(more),
    encoding: "utf8",
  });

/** What the program says, below what the cache's upkeep prints. */
const says = (folder: string, more: Record<string, string> = {}) =>
  runWith(more, folder, "cargo", "run", "-q", "--offline").stdout.trim().split("\n").at(-1);
const own = (folder: string, name: string) => `${name} ${join(folder, "named")}`;

describe("worktrees that share one Rust build cache (pli_7aab8f63)", () => {
  it("each run the code of their own folder, whichever built last", () => {
    const { first, second } = worktrees();
    // The second worktree's files are the newer ones, and the first one's builds come later.
    expect(says(second)).toBe(own(second, "second"));
    expect(says(first)).toBe(own(first, "first"));
    expect(says(second)).toBe(own(second, "second"));
    expect(says(first)).toBe(own(first, "first"));
  }, 120_000);

  it("build their own code under a lock that another worktree's command took", () => {
    const { first, second } = worktrees();
    says(first);
    // As an install does, which holds the cache from one worktree and builds the tag in another.
    const nested = `cd '${second}' && '${process.execPath}' '${wrapperOf(second)}' cargo run -q --offline`;
    expect(run(first, "sh", "-c", nested).stdout.trim()).toBe(own(second, "second"));
    expect(says(first)).toBe(own(first, "first"));
  }, 120_000);

  it("find no program that another worktree built", () => {
    const { first, second, cache } = worktrees();
    const program = join(cache, "debug", "own-says");
    says(first);
    expect(existsSync(program)).toBe(true);
    // As a measurement does that starts what an earlier command built.
    expect(run(second, "test", "-e", program).status).toBe(1);
  }, 120_000);

  it("reuse what the same worktree built before", () => {
    const { first, cache } = worktrees();
    says(first);
    const built = () => {
      const { stderr } = run(first, "cargo", "build", "--offline");
      return stderr.includes("Compiling");
    };
    expect(built()).toBe(false);
    expect(readFileSync(join(cache, ".lervo-worktree"), "utf8")).toContain(first);
  }, 120_000);

  it("run their own code when Cargo keeps what it builds in a folder of its own", () => {
    const { first, second, cache } = worktrees();
    const more = { CARGO_BUILD_BUILD_DIR: join(cache, "..", "build-dir") };
    expect(says(second, more)).toBe(own(second, "second"));
    expect(says(first, more)).toBe(own(first, "first"));
    expect(says(second, more)).toBe(own(second, "second"));
  }, 120_000);

  it("clean again after a cleaning that was cut short, whichever comes next", () => {
    const { first, second, cache } = worktrees();
    says(first);
    // A Cargo that is killed with its wrapper while it cleans, once it has removed the record that
    // the program is built and one of the two files that rustc's incremental cache needs together.
    const bin = join(cache, "..", "bin");
    mkdirSync(bin);
    const real = execFileSync("rustup", ["which", "cargo"], { encoding: "utf8" }).trim();
    const cut =
      `#!/bin/sh\nif [ "$1" = clean ]; then\n` +
      `  cd "$CARGO_TARGET_DIR" || exit 1\n` +
      `  find . -type f \\( -path '*fingerprint/own-says*' -o -name query-cache.bin \\) -delete\n` +
      `  kill -9 $PPID\n  exit 1\nfi\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, "cargo"), cut, { mode: 0o755 });
    const more = { PATH: `${bin}:${process.env.PATH}` };
    expect(runWith(more, second, "cargo", "build", "-q", "--offline").status).not.toBe(0);
    expect(says(first)).toBe(own(first, "first"));
    expect(says(second)).toBe(own(second, "second"));
  }, 120_000);

  it("leave alone what others put in a build folder that a person set", () => {
    const { first, second, cache } = worktrees();
    const target = join(cache, "..", "a-person's");
    const more = { CARGO_TARGET_DIR: target };
    const theirs = ["debug/notes.txt", "release/other-tool", "release/bundle/dmg/Other.dmg"];
    for (const path of theirs) {
      mkdirSync(dirname(join(target, path)), { recursive: true });
      writeFileSync(join(target, path), "theirs");
    }
    expect(says(second, more)).toBe(own(second, "second"));
    expect(says(first, more)).toBe(own(first, "first"));
    expect(theirs.filter((path) => !existsSync(join(target, path)))).toEqual([]);
  }, 120_000);

  it("wait for a command whose wrapper was killed, for as long as it goes on", async () => {
    const { first, second } = worktrees();
    const started = join(first, "started");
    const ended = join(first, "ended");
    const command = `touch '${started}'; sleep 3; touch '${ended}'`;
    const wrapper = spawn(process.execPath, [wrapperOf(first), "sh", "-c", command], {
      cwd: first,
      env: environment(),
      stdio: "ignore",
    });
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });
    wrapper.kill("SIGKILL");
    expect(existsSync(ended)).toBe(false);
    expect(run(second, "test", "-e", ended).status).toBe(0);
  }, 120_000);
});
