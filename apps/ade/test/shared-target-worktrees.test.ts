import { execFileSync, spawnSync } from "node:child_process";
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
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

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

/** Runs `command` from `folder` through its wrapper, as a package script does. */
function run(folder: string, ...command: string[]) {
  const { CARGO_TARGET_DIR: _, LERVO_SHARED_TARGET_HELD: __, ...env } = process.env;
  const wrapper = join(folder, "scripts/with-shared-target.mjs");
  return spawnSync(process.execPath, [wrapper, ...command], { cwd: folder, env, encoding: "utf8" });
}

/** What the program says, below what the cache's upkeep prints. */
const says = (folder: string) =>
  run(folder, "cargo", "run", "-q", "--offline").stdout.trim().split("\n").at(-1);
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
    const wrapper = join(second, "scripts/with-shared-target.mjs");
    const nested = `cd '${second}' && '${process.execPath}' '${wrapper}' cargo run -q --offline`;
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
});
