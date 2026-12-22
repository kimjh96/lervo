// Pruning the Rust build cache every worktree shares (ADR-0870; ADE performance, "Build cache").
// Worktrees share the builds of dependencies, and each leaves its own builds of the workspace's
// crates, which a removed worktree never comes back for. Builds also leave incremental caches and
// older builds from other features or test targets. A prune drops what has gone unused and keeps
// the cache under a bound. It runs while no Cargo build does (`prune-build-cache.mjs`); a build
// removed too early is made again once.
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The most the cache may hold after a prune. */
export const BUILD_CACHE_BOUND = 16 * 1024 ** 3;
/** How often the cache is pruned, at most. */
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
/** How long an incremental cache may go untouched before it is dropped. */
export const INCREMENTAL_UNUSED_MS = 3 * 24 * 60 * 60 * 1000;
/** How long an older build of a crate may stay once a newer build of it came. */
export const UNIT_UNUSED_MS = 14 * 24 * 60 * 60 * 1000;
/** The same once the cache is over its bound: long enough to keep every build of one day's work. */
const UNIT_UNUSED_OVER_BOUND_MS = 24 * 60 * 60 * 1000;
/** The file whose time says when the directory was last pruned. */
const STAMP = ".lervo-pruned";
/** The build profiles Cargo keeps in the directory. */
export const PROFILES = ["debug", "release"];
/** The file in a profile that Cargo locks while it builds. */
export const CARGO_LOCK = ".cargo-build-lock";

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

/** The builds of crates in `directory`, each named by its dep-info file. */
const crates = (directory) =>
  readdirSync(directory)
    .filter((name) => name.endsWith(".d"))
    .map((name) => name.slice(0, -2))
    .map((stem) => ({ stem, crate: crateOf(stem), path: join(directory, `${stem}.d`) }));

/**
 * The build scripts in `directory`. A package has one directory for the script and another for what
 * running it wrote; a new run does not replace the script, so the two are told apart.
 */
const buildScripts = (directory) =>
  readdirSync(directory).map((stem) => {
    const path = join(directory, stem);
    return { stem, crate: `${crateOf(stem)}${existsSync(join(path, "out")) ? " run" : ""}`, path };
  });

/**
 * What a profile holds that has gone unused at `now`: incremental caches untouched for
 * `INCREMENTAL_UNUSED_MS`, and builds of a crate, by their `<crate>-<hash>` stem, that a newer
 * build of the same crate followed `unitUnusedMs` later or more. Cargo rewrites nothing of a
 * build it reuses, so a crate's only build, or its newest, stays however old it is: a dependency
 * used every day is never rebuilt (Bora on #1186).
 */
export function unusedIn(profile, now = Date.now(), unitUnusedMs = UNIT_UNUSED_MS) {
  const incremental = join(profile, "incremental");
  const caches = existsSync(incremental)
    ? readdirSync(incremental).filter(
        (name) => now - newestUnder(join(incremental, name)) >= INCREMENTAL_UNUSED_MS,
      )
    : [];
  const units = [];
  for (const place of ["deps", "examples", "build"]) {
    const directory = join(profile, place);
    if (!existsSync(directory)) continue;
    const builds = (place === "build" ? buildScripts : crates)(directory).map((build) => ({
      ...build,
      built: Math.max(
        newestUnder(build.path),
        ...fingerprintsOf(profile, build.stem).map((path) => newestUnder(path)),
      ),
    }));
    const newest = new Map();
    for (const build of builds)
      newest.set(build.crate, Math.max(newest.get(build.crate) ?? 0, build.built));
    for (const build of builds)
      if (
        newest.get(build.crate) - build.built >= unitUnusedMs &&
        now - build.built >= unitUnusedMs
      )
        units.push({ place, stem: build.stem });
  }
  return { caches, units };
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

/** Removes what a profile holds, except the lock file: Cargo may be waiting on it. */
function emptyProfile(profile) {
  if (!existsSync(profile)) return;
  for (const name of readdirSync(profile))
    if (name !== CARGO_LOCK) rmSync(join(profile, name), { recursive: true, force: true });
}

/** Drops what `unusedIn` finds in every profile and answers how much that was. */
function dropUnused(target, now, unitUnusedMs) {
  let caches = 0;
  let units = 0;
  for (const name of PROFILES) {
    const profile = join(target, name);
    if (!existsSync(profile)) continue;
    const unused = unusedIn(profile, now, unitUnusedMs);
    for (const cache of unused.caches)
      rmSync(join(profile, "incremental", cache), { recursive: true, force: true });
    for (const unit of unused.units) removeUnit(profile, unit);
    caches += unused.caches.length;
    units += unused.units.length;
  }
  return { caches, units };
}

/**
 * Prunes the cache at `target` at `now`: what has gone unused, then, while it holds more than
 * `bound`, the remaining incremental caches, the builds a newer one followed a day later or more,
 * and last everything, which the next build makes again. Answers the bytes before and after, and
 * how many caches and builds it dropped as unused.
 */
export function pruneBuildCache(target, { bound = BUILD_CACHE_BOUND, now = Date.now() } = {}) {
  const before = sizeOf(target);
  const { caches, units } = dropUnused(target, now, UNIT_UNUSED_MS);
  if (sizeOf(target) > bound)
    for (const name of PROFILES)
      rmSync(join(target, name, "incremental"), { recursive: true, force: true });
  const superseded =
    sizeOf(target) > bound ? dropUnused(target, now, UNIT_UNUSED_OVER_BOUND_MS).units : 0;
  if (sizeOf(target) > bound) for (const name of PROFILES) emptyProfile(join(target, name));
  writeFileSync(join(target, STAMP), `${new Date(now).toISOString()}\n`);
  return { before, after: sizeOf(target), caches, units: units + superseded };
}
