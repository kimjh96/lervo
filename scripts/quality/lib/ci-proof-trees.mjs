import { execFileSync } from "node:child_process";

import { parse } from "yaml";

const MAXIMUM_OUTPUT_BYTES = 256 * 1024 * 1024;
export const LOCKFILE = "pnpm-lock.yaml";

/** What `git grep` ends with when no line matches. */
const NO_MATCH = 1;

const memo = (compute) => {
  const values = new Map();
  return (key) => {
    if (!values.has(key)) values.set(key, compute(key));
    return values.get(key);
  };
};

/** Each locked package's versions by name, from keys such as `@scope/name@1.0.0(peer@2.0.0)`. */
function lockedVersions(lock) {
  const versions = new Map();
  for (const key of Object.keys(lock.packages ?? {})) {
    const [name, version] = [key.slice(0, key.indexOf("@", 1)), key.slice(key.indexOf("@", 1) + 1)];
    versions.set(name, [...(versions.get(name) ?? []), version]);
  }
  return new Map([...versions].map(([name, all]) => [name, all.toSorted().join(" ")]));
}

/**
 * Every package, with its version, that `importer` gets with its dependency `name`. An entry names the
 * version alone, or the whole key when the dependency is an alias of another package.
 */
function resolutionOf({ importers = {}, snapshots = {} }, importer, name) {
  const keyOf = (each, version) =>
    Object.hasOwn(snapshots, `${each}@${version}`) ? `${each}@${version}` : version;
  const { dependencies, devDependencies, optionalDependencies } = importers[importer] ?? {};
  const own = { ...dependencies, ...devDependencies, ...optionalDependencies }[name];
  const found = new Set(own === undefined ? [] : [keyOf(name, own.version)]);
  for (const key of found) {
    const next = { ...snapshots[key]?.dependencies, ...snapshots[key]?.optionalDependencies };
    for (const [each, version] of Object.entries(next)) found.add(keyOf(each, version));
  }
  return [...found].toSorted().join(" ");
}

/**
 * What differs between two trees of the repository, from Git alone (ADR-1183, step 3): the one a
 * test passed on and the one to judge. Each question is answered once and kept.
 */
export function compareTrees(repositoryRoot, before, after) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: MAXIMUM_OUTPUT_BYTES,
    });
  const grep = (...args) => {
    try {
      return git("grep", ...args);
    } catch (error) {
      if (error.status === NO_MATCH) return "";
      throw error;
    }
  };
  const changes = new Map();
  const fields = git("diff", "--name-status", "--no-renames", "-z", before, after).split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2)
    changes.set(fields[index + 1], fields[index]);
  const paths = memo(
    (tree) => new Set(git("ls-tree", "-r", "--name-only", "-z", tree).split("\0").filter(Boolean)),
  );
  const textIn = memo((tree) => memo((path) => git("show", `${tree}:${path}`)));
  const text = (tree, path) => (paths(tree).has(path) ? textIn(tree)(path) : null);
  const lock = memo((tree) => parse(text(tree, LOCKFILE) ?? "") ?? {});
  const locked = memo((tree) => lockedVersions(lock(tree)));
  const comesOrGoes = [...changes].filter(([, kind]) => kind === "A" || kind === "D");
  return {
    changed: [...changes.keys()],
    /** Whether a file has other bytes, came, or went, or a directory lost its last file. */
    isChanged: memo(
      (path) =>
        changes.has(path) ||
        (comesOrGoes.some(([each, kind]) => kind === "D" && each.startsWith(`${path}/`)) &&
          ![...paths(after)].some((each) => each.startsWith(`${path}/`))),
    ),
    /** A changed path at or below a directory. */
    changedBelow: memo(
      (directory) =>
        [...changes.keys()].find(
          (path) => directory === "." || path === directory || path.startsWith(`${directory}/`),
        ) ?? null,
    ),
    /** A path that came to or left a directory, or `null`; a plain listing shows only its own. */
    listingChange(directory, recursive) {
      const prefix = directory === "." ? "" : `${directory}/`;
      const inside = comesOrGoes.filter(([path]) => path.startsWith(prefix));
      const [first] = inside.find(([path, kind]) => {
        const rest = path.slice(prefix.length);
        if (recursive || !rest.includes("/")) return true;
        // A directory comes with its first file and goes with its last.
        const child = `${prefix}${rest.slice(0, rest.indexOf("/"))}/`;
        const other = paths(kind === "A" ? before : after);
        return ![...other].some((each) => each.startsWith(child));
      }) ?? [null];
      return first;
    },
    /** Whether a path that was missing is there now, as a file or as a directory. */
    appeared: (path) =>
      comesOrGoes.some(
        ([each, kind]) => kind === "A" && (each === path || each.startsWith(`${path}/`)),
      ),
    textBefore: (path) => text(before, path),
    textAfter: (path) => text(after, path),
    existsBefore: (path) => paths(before).has(path),
    existsAfter: (path) => paths(after).has(path),
    /** Each line of the earlier tree, as `[path, line]`, that matches `pattern` in a file of `globs`. */
    linesBefore: (pattern, globs) =>
      grep("-zE", "--no-line-number", "-e", pattern, before, "--", ...globs)
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [place, text] = line.split("\0");
          return [place.slice(before.length + 1), text];
        }),
    /** Whether the lockfile names other versions of a package. */
    packageChanged: (name) =>
      changes.has(LOCKFILE) && locked(before).get(name) !== locked(after).get(name),
    /** Whether `importer` gets another version with its dependency `name`, or of what that needs. */
    resolutionChanged: (importer, name) =>
      changes.has(LOCKFILE) &&
      resolutionOf(lock(before), importer, name) !== resolutionOf(lock(after), importer, name),
  };
}
