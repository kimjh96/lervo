// Pruning the shared Rust build cache (ADE performance, "Build cache"; pli_8be15a11). Cargo hashes
// the workspace's crates relative to the workspace root, so every linked worktree builds into the
// same units and a removed worktree leaves nothing of its own. What grows is what builds leave
// behind: incremental caches and older builds of a crate, from other branches, features, or test
// targets. The directory grew from 2.5 GB to 7.4 GB in a day. A prune drops what has gone unused
// and keeps the directory under a bound. It runs under the directory's lock (`target-lock.mjs`),
// so no build or test reads what it removes; a unit removed too early is built again once, for all.
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The most the shared directory may hold after a prune. */
export const SHARED_TARGET_BOUND = 16 * 1024 ** 3;
/** How often the wrapper prunes, at most. */
export const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
/** How long an incremental cache may go untouched before it is dropped. */
export const INCREMENTAL_UNUSED_MS = 3 * 24 * 60 * 60 * 1000;
/** How long an older build of a crate may stay once a newer build of it came. */
export const UNIT_UNUSED_MS = 14 * 24 * 60 * 60 * 1000;
/** The file whose time says when the directory was last pruned. */
const STAMP = ".lervo-pruned";
/** How Cargo ends the name of a build it keeps directly in a profile's own directories. */
const UNIT_NAME = /-[0-9a-f]{16}$/u;
/** The build profiles Cargo keeps in the directory. */
export const PROFILES = ["debug", "release"];

/** The newest modification time under `path`, without following links. */
function newestUnder(path) {
  const status = statSync(path, { throwIfNoEntry: false });
  if (status === undefined) return 0;
  if (!status.isDirectory()) return status.mtimeMs;
  let newest = status.mtimeMs;
  for (const entry of readdirSync(path, { withFileTypes: true }))
    if (!entry.isSymbolicLink()) newest = Math.max(newest, newestUnder(join(path, entry.name)));
  return newest;
}

/** A unit's hash, the last part of its `<crate>-<hash>` stem. */
const hashOf = (stem) => stem.slice(stem.lastIndexOf("-") + 1);
/** A unit's crate, the stem without its hash. */
const crateOf = (stem) => stem.slice(0, stem.lastIndexOf("-"));

/**
 * A unit's fingerprint directories. They take the package's name, which may hold a dash where the
 * crate's name holds an underscore (`proc-macro2` against `proc_macro2`), so they are found by the
 * hash (Bora on #1186).
 */
function fingerprintsOf(profile, stem) {
  const fingerprints = join(profile, ".fingerprint");
  if (!existsSync(fingerprints)) return [];
  const hash = `-${hashOf(stem)}`;
  return readdirSync(fingerprints)
    .filter((name) => name.endsWith(hash))
    .map((name) => join(fingerprints, name));
}

/**
 * What a profile holds that has gone unused at `now`: incremental caches untouched for
 * `INCREMENTAL_UNUSED_MS`, and builds of a crate, by their `<crate>-<hash>` stem, that a newer
 * build of the same crate followed `UNIT_UNUSED_MS` ago or more. Cargo rewrites nothing of a
 * build it reuses, so a crate's only build, or its newest, stays however old it is: a dependency
 * used every day is never rebuilt (Bora on #1186).
 */
export function unusedIn(profile, now = Date.now()) {
  const incremental = join(profile, "incremental");
  const caches = existsSync(incremental)
    ? readdirSync(incremental).filter(
        (name) => now - newestUnder(join(incremental, name)) >= INCREMENTAL_UNUSED_MS,
      )
    : [];
  const units = [];
  for (const place of ["deps", "examples"]) {
    const directory = join(profile, place);
    if (!existsSync(directory)) continue;
    const builds = readdirSync(directory)
      .filter((name) => name.endsWith(".d"))
      .map((name) => {
        const stem = name.slice(0, -2);
        const built = Math.max(
          newestUnder(join(directory, name)),
          ...fingerprintsOf(profile, stem).map((path) => newestUnder(path)),
        );
        return { stem, crate: crateOf(stem), built };
      });
    const newest = new Map();
    for (const build of builds)
      newest.set(build.crate, Math.max(newest.get(build.crate) ?? 0, build.built));
    for (const build of builds)
      if (
        newest.get(build.crate) - build.built >= UNIT_UNUSED_MS &&
        now - build.built >= UNIT_UNUSED_MS
      )
        units.push({ place, stem: build.stem });
  }
  return { caches, units };
}

/**
 * How many packages a profile holds the builds of in an order this module does not read. From
 * 1.100, Cargo keeps a unit under `build/<package>/<hash>`, where it kept the outputs of build
 * scripts alone before, by `<package>-<hash>` (Orin on #2348).
 */
function unreadIn(profile) {
  const directory = join(profile, "build");
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter((name) => !UNIT_NAME.test(name)).length;
}

/** Removes one unit's outputs and its fingerprints. */
function removeUnit(profile, { place, stem }) {
  const directory = join(profile, place);
  for (const name of readdirSync(directory))
    if (name.startsWith(`${stem}.`) || name.startsWith(`lib${stem}.`) || name === stem)
      rmSync(join(directory, name), { recursive: true, force: true });
  for (const path of fingerprintsOf(profile, stem)) rmSync(path, { recursive: true, force: true });
}

/**
 * The bytes under `path`, without following links, counting each file once: Cargo hard-links what
 * it builds into more than one place, so a sum over every name counted it twice.
 */
export function sizeOf(path, seen = new Set()) {
  const status = statSync(path, { throwIfNoEntry: false });
  if (status === undefined) return 0;
  if (!status.isDirectory()) {
    const file = `${status.dev}:${status.ino}`;
    if (seen.has(file)) return 0;
    seen.add(file);
    return status.size;
  }
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true }))
    if (!entry.isSymbolicLink()) total += sizeOf(join(path, entry.name), seen);
  return total;
}

/** Whether the directory at `target` was not pruned within `PRUNE_EVERY_MS` of `now`. */
export function pruneDue(target, now = Date.now()) {
  const status = statSync(join(target, STAMP), { throwIfNoEntry: false });
  return status === undefined || now - status.mtimeMs >= PRUNE_EVERY_MS;
}

/**
 * Prunes the shared directory at `target` at `now`: what has gone unused, then, while it holds
 * more than `bound`, the remaining incremental caches, and then the profiles themselves, which the
 * next build makes again. Answers the bytes before and after, how many caches and units it dropped
 * as unused, and of how many packages it could not read the builds, which only the bound holds.
 */
export function pruneSharedTarget(target, { bound = SHARED_TARGET_BOUND, now = Date.now() } = {}) {
  const before = sizeOf(target);
  let caches = 0;
  let units = 0;
  let unread = 0;
  for (const name of PROFILES) {
    const profile = join(target, name);
    if (!existsSync(profile)) continue;
    const unused = unusedIn(profile, now);
    for (const cache of unused.caches)
      rmSync(join(profile, "incremental", cache), { recursive: true, force: true });
    for (const unit of unused.units) removeUnit(profile, unit);
    caches += unused.caches.length;
    units += unused.units.length;
    unread += unreadIn(profile);
  }
  if (sizeOf(target) > bound)
    for (const name of PROFILES)
      rmSync(join(target, name, "incremental"), { recursive: true, force: true });
  if (sizeOf(target) > bound)
    for (const name of PROFILES) rmSync(join(target, name), { recursive: true, force: true });
  writeFileSync(join(target, STAMP), `${new Date(now).toISOString()}\n`);
  return { before, after: sizeOf(target), caches, units, unread };
}
