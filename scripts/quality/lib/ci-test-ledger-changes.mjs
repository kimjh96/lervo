import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";

// Vite bundles the CI configuration with this module, and a bundle cannot import CommonJS.
const { DEPENDENCY_STORE, createCiTestPathClassifier, storedDependencyId } = createRequire(
  import.meta.url,
)("./ci-test-input-paths.cjs");

/**
 * What changed in the repository while a shard ran (ADR-1031), whoever changed it. The recorder
 * sees no write of a child without a record of its own, so the ledger compares the tree before the
 * first test with the tree after the last one. An entry whose inode and change time are the same
 * in both was not itself written, replaced or moved: a program can set a modification time, never
 * a change time. A move of a directory above it changes that directory and the one that holds it.
 * This names no command and needs no clock.
 */
const ROOT = ".";
// A closure that reads `.git` is already `git_in_repository`.
const UNCOMPARED = new Set([".git"]);
/** A directory that holds packages: `node_modules`, a scope in it, or pnpm's store. */
const PACKAGE_CONTAINER = /(?:^|\/)node_modules(?:\/(?:@[^/]+|\.pnpm))?$/u;

/** Every entry below `root` except `.git`, by repository path; links are entries, not followed. */
export function readCiTestTree(root) {
  const entries = new Map();
  const add = (path, link) => {
    const { ino, ctimeNs } = lstatSync(resolve(root, path), { bigint: true });
    entries.set(path, { identity: `${ino}:${ctimeNs}`, link });
  };
  const directories = [ROOT];
  add(ROOT, false);
  for (let directory = directories.pop(); directory !== undefined; directory = directories.pop())
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
      const path = directory === ROOT ? entry.name : `${directory}/${entry.name}`;
      if (UNCOMPARED.has(path)) continue;
      add(path, entry.isSymbolicLink());
      if (entry.isDirectory()) directories.push(path);
    }
  return entries;
}

/** The paths that were added, removed, or have another inode or change time. */
function changedPaths(before, after) {
  const changed = new Set();
  for (const [path, { identity }] of after)
    if (before.get(path)?.identity !== identity) changed.add(path);
  for (const path of before.keys()) if (!after.has(path)) changed.add(path);
  return changed;
}

const parentOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ROOT);

/** Compares two trees of `root`, which still holds the second one. */
export function compareCiTestTrees(root, before, after) {
  const changed = changedPaths(before, after);
  const holdsChange = new Set();
  const dependencies = new Set();
  let containerChanged = false;
  const classify = createCiTestPathClassifier({
    repositoryRoots: [root],
    temporaryRoots: [],
    toolchainRoots: [],
  });
  for (const path of changed) {
    for (let parent = path; parent !== ROOT;) {
      parent = parentOf(parent);
      holdsChange.add(parent);
    }
    containerChanged ||= PACKAGE_CONTAINER.test(path);
    const { kind, path: key } = classify(resolve(root, path));
    if (kind !== "dependency") continue;
    dependencies.add(key);
    // A read through a link names the package, not the store entry the link leads to.
    const linked = classify(resolve(root, path.slice(path.lastIndexOf("node_modules/"))));
    if (linked.kind === "dependency") dependencies.add(linked.path);
  }

  /**
   * Whether `path` may have stood elsewhere for a while with another entry in its place: a move
   * changes the entry and the directory that holds it. Unrelated changes to both look the same.
   */
  const replaced = (path) => changed.has(path) && changed.has(parentOf(path));

  /** Whether `path` or a directory above it was replaced, which nothing inside it shows. */
  function displaced(path) {
    for (let entry = path; entry !== ROOT; entry = parentOf(entry))
      if (replaced(entry)) return true;
    return false;
  }

  // A displaced container held other packages for a while, though no entry in it changed.
  for (const path of after.keys())
    containerChanged ||= PACKAGE_CONTAINER.test(path) && displaced(path);

  const realRoot = realpathSync(root);
  /** Whether a link leads, through any others, to an entry the trees show. */
  function leadsInside(path) {
    try {
      const target = relative(realRoot, realpathSync(resolve(root, path)))
        .split(sep)
        .join("/");
      return target === "" || after.has(target);
    } catch {
      return false;
    }
  }

  /**
   * Whether a read of `path` may have met other content. It takes the steps the read took, through
   * each link, because a directory on the way may have been replaced. A path that is not there was
   * perhaps there for a while, which the change time of its nearest directory shows.
   */
  function touched(path) {
    if (changed.has(path)) return true;
    let current = ROOT;
    const steps = path === ROOT ? [] : path.split("/");
    while (steps.length > 0) {
      const step = steps.shift();
      if (step === "..") {
        if (current === ROOT) return true;
        current = parentOf(current);
        continue;
      }
      const next = current === ROOT ? step : `${current}/${step}`;
      const entry = after.get(next);
      if (entry === undefined) return changed.has(current);
      if (replaced(next)) return true;
      if (!entry.link) {
        current = next;
        continue;
      }
      if (!leadsInside(next)) return true;
      const target = readlinkSync(resolve(root, next));
      if (isAbsolute(target)) current = ROOT;
      const route = isAbsolute(target) ? relative(realRoot, target) : target;
      steps.unshift(...route.split(sep).filter((part) => part !== "" && part !== "."));
    }
    return changed.has(current) || holdsChange.has(current);
  }

  /**
   * Whether a package a closure names by its key may have been another one. A store key names one
   * directory, which is unchanged when it is there and was not displaced. Any other key names no
   * single path, so a package that came or went in any container could have been the one a file
   * looked for.
   */
  function dependencyTouched(key) {
    if (dependencies.has(key)) return true;
    const id = storedDependencyId(key);
    const entry = id === null ? null : `${DEPENDENCY_STORE}/${id}`;
    const stored = entry !== null && after.has(entry) && !displaced(entry);
    return containerChanged && !stored;
  }

  return {
    changed: [...changed].sort(),
    /** The first of a closure's repository paths and dependency keys that changed, or `null`. */
    firstOf: ({ paths, dependencies: keys }) =>
      paths.find(touched) ?? keys.find(dependencyTouched) ?? null,
  };
}
