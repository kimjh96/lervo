// Which worktree the shared Rust build cache holds the build of (ADE performance, "Build cache";
// pli_7aab8f63). Cargo names the workspace's own crates by their path inside the workspace, so
// every linked worktree builds them into the same units, and it takes a unit as fresh when no
// source file is newer than it. Another worktree's build is newer than this worktree's files, so
// Cargo linked and ran the other worktree's code, and its tests read that worktree's fixtures. A
// command that holds the cache therefore takes it over first: when the last build was another
// worktree's, that worktree's builds of the workspace's own crates are forgotten, and Cargo builds
// them from this worktree. Dependencies come from the registry and stay, for every worktree.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PROFILES } from "./shared-target-prune.mjs";

/** The file that names the workspace whose own crates the cache holds. */
const MARK = ".lervo-worktree";
/** The hash Cargo ends a unit's name with; what it puts in place for people to run has none. */
const UNIT_HASH = /-[0-9a-f]{16}(?=\.|$)/u;

const namesIn = (directory) => (existsSync(directory) ? readdirSync(directory) : []);

/** The names of the packages of the Cargo workspace at `workspace`. */
function ownPackages(workspace) {
  const manifest = join(workspace, "Cargo.toml");
  const metadata = execFileSync(
    "cargo",
    ["metadata", "--no-deps", "--offline", "--format-version=1", "--manifest-path", manifest],
    { cwd: workspace, encoding: "utf8", maxBuffer: 64 << 20 },
  );
  return new Set(JSON.parse(metadata).packages.map(({ name }) => name));
}

/** The fingerprints in `target`, without which Cargo builds a unit again, with their package. */
function fingerprintsIn(target) {
  return PROFILES.flatMap((profile) => {
    const directory = join(target, profile, ".fingerprint");
    return namesIn(directory).map((name) => ({
      path: join(directory, name),
      package: name.replace(UNIT_HASH, ""),
    }));
  });
}

/** What Cargo and Tauri put in place to run by name: programs, libraries, examples, and bundles. */
function finishedIn(target) {
  return PROFILES.flatMap((name) => {
    const profile = join(target, name);
    const examples = join(profile, "examples");
    const files = existsSync(profile)
      ? readdirSync(profile, { withFileTypes: true }).filter(
          (entry) => !entry.isDirectory() && !entry.name.startsWith("."),
        )
      : [];
    return [
      ...files.map((entry) => join(profile, entry.name)),
      ...namesIn(examples)
        .filter((example) => !UNIT_HASH.test(example))
        .map((example) => join(examples, example)),
      join(profile, "bundle"),
    ];
  });
}

/**
 * Makes the build cache at `target` the one of the Cargo workspace at `workspace`. The caller holds
 * the cache's lock. The mark is written last, so a takeover that was cut short is done again.
 */
export function takeOver(target, workspace) {
  const mark = join(target, MARK);
  if (existsSync(mark) && readFileSync(mark, "utf8").trim() === workspace) return;
  const fingerprints = fingerprintsIn(target);
  if (fingerprints.length > 0) {
    const own = ownPackages(workspace);
    for (const fingerprint of fingerprints)
      if (own.has(fingerprint.package)) rmSync(fingerprint.path, { recursive: true, force: true });
  }
  for (const path of finishedIn(target)) rmSync(path, { recursive: true, force: true });
  writeFileSync(mark, `${workspace}\n`);
}
