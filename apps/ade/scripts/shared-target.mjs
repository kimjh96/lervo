// One Rust build cache for every linked worktree of a checkout (ADE performance, "Build cache").
// Each conversation works in its own linked worktree, and each built its own `target`, about 9 GB,
// so a Mac with seven idle conversations held 58 GB of the same build (2026-12-04). In a linked
// worktree, Cargo now builds into one directory under the checkout's shared Git directory, which
// every worktree of that checkout reads. The main checkout and CI, which are not linked worktrees,
// keep `apps/ade/target`, where CI's cache looks. A `CARGO_TARGET_DIR` already set wins.
//
//   node scripts/with-shared-target.mjs cargo clippy --workspace
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const git = (cwd, ...args) =>
  execFileSync("git", ["rev-parse", "--path-format=absolute", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/**
 * Where Cargo builds the ADE from `cwd`: the shared directory in a linked worktree, otherwise
 * `undefined`, which leaves Cargo's own `target`. `environment` is the process environment.
 */
export function sharedTargetDir(cwd = root, environment = process.env) {
  if (environment.CARGO_TARGET_DIR) return environment.CARGO_TARGET_DIR;
  try {
    const own = git(cwd, "--git-dir");
    const common = git(cwd, "--git-common-dir");
    return own === common ? undefined : join(common, "lervo-cargo-target", "ade");
  } catch {
    return undefined;
  }
}

/** The ADE's Cargo workspace in the worktree that `cwd` is in, or this one outside a checkout. */
export function workspaceOf(cwd = root) {
  try {
    const place = relative(git(root, "--show-toplevel"), root);
    return join(git(cwd, "--show-toplevel"), place);
  } catch {
    return root;
  }
}

/** The environment a Cargo build runs in: the process's, with the shared target when it applies. */
export function cargoEnvironment(cwd = root, environment = process.env) {
  const target = sharedTargetDir(cwd, environment);
  return target === undefined ? environment : { ...environment, CARGO_TARGET_DIR: target };
}

/** Where Cargo puts what it builds from the ADE: the shared directory, or `apps/ade/target`. */
export const targetDir = (cwd = root) => sharedTargetDir(cwd) ?? join(root, "target");
