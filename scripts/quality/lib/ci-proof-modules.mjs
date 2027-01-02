import { dirname, join, relative } from "node:path/posix";

const SOURCE_OF = new Map([
  [".js", [".ts", ".tsx", ".js"]],
  [".mjs", [".mts", ".mjs"]],
  [".cjs", [".cts", ".cjs"]],
]);

/** What Vite adds to an import without an extension, in its order. */
const ADDED = ["", ".mjs", ".js", ".mts", ".ts", ".tsx", "/index.js", "/index.ts", "/index.tsx"];

/** A specifier's package name: `@scope/name/part` is `@scope/name`. */
const packageNameOf = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * The file that `specifier` names in `from`, or `null` when it is none of the repository. `exists`:
 * whether the tree has a path. `entries`: from `workspaceEntries`. `folders`: the folder of each
 * workspace package by its name. A package that the tests find through its own manifest has no entry,
 * and then its whole folder is the answer, because any file in it may be meant.
 */
export function moduleAt(from, specifier, { entries, folders, exists }) {
  if (specifier.startsWith(".")) {
    const path = join(dirname(from), specifier);
    const extension = /\.[cm]?js$/u.exec(path)?.[0];
    const candidates =
      extension === undefined
        ? ADDED.map((added) => path + added)
        : SOURCE_OF.get(extension).map((source) => path.slice(0, -extension.length) + source);
    return candidates.find(exists) ?? null;
  }
  const entry = entries.get(specifier);
  return entry !== undefined && exists(entry)
    ? entry
    : (folders.get(packageNameOf(specifier)) ?? null);
}

/**
 * Where the tests read each workspace package from, by its import name, from the aliases of the
 * Vitest configuration. They are the setup, so a tree that changes them ends every proof anyway.
 */
export const workspaceEntries = (alias, root) =>
  new Map(Object.entries(alias).map(([name, path]) => [name, relative(root, path)]));
