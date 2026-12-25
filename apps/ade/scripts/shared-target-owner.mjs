// Which worktree the shared Rust build cache holds the build of (ADE performance, "Build cache";
// pli_7aab8f63). Cargo names the workspace's own crates by their path inside the workspace, so
// every linked worktree builds them into the same units, and it takes a unit as fresh when no
// source file is newer than it. Another worktree's build is newer than this worktree's files, so
// Cargo linked and ran the other worktree's code, and its tests read that worktree's fixtures. A
// command that holds the cache therefore takes it over first: when the last build was another
// worktree's, Cargo cleans the workspace's own crates and builds them from this worktree.
// Dependencies come from the registry and stay, for every worktree. Cargo does the cleaning, since
// where it keeps a unit is its own and changes between versions, and nothing else is removed: the
// directory can be one a person set, with files of theirs in it (Orin on #2348). An app bundle
// stays too; the install, the one script that reads it, reads the one it has just made.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PROFILES } from "./shared-target-prune.mjs";

/** The file that names the workspace whose own crates the cache holds, and the Cargo it used. */
const MARK = ".lervo-worktree";
/** Cargo's names for the profiles that build into the directories of `PROFILES`. */
const CARGO_PROFILES = ["dev", "release"];

/**
 * Makes the build cache at `target` the one of the Cargo workspace at `workspace`. The caller holds
 * the cache's lock. The mark goes before Cargo cleans and comes back after it: a half-cleaned cache
 * belongs to no worktree, so whichever comes next cleans it again, the former owner too. The mark
 * names Cargo's version too: a Cargo cleans only the places it knows, so while worktrees use two
 * versions, a change of version cleans again with the Cargo that builds next.
 */
export function takeOver(target, workspace) {
  const cargo = (...args) =>
    execFileSync("cargo", args, {
      cwd: workspace,
      encoding: "utf8",
      env: { ...process.env, CARGO_TARGET_DIR: target },
      stdio: ["ignore", "pipe", "inherit"],
    });
  const mark = join(target, MARK);
  const owner = `${workspace}\n${cargo("--version").trim()}\n`;
  if (existsSync(mark) && readFileSync(mark, "utf8") === owner) return;
  rmSync(mark, { force: true });
  if (PROFILES.some((name) => existsSync(join(target, name))))
    for (const profile of CARGO_PROFILES)
      cargo("clean", "--quiet", "--workspace", "--profile", profile);
  writeFileSync(mark, owner);
}
