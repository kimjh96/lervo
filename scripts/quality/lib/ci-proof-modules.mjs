import { dirname, join, relative } from "node:path/posix";

import { hasSourceParts, sourceParts } from "./ci-proof-source-parts.mjs";

/**
 * Whether a module that a test loaded is still the same (ADR-1228): every function it had, also one
 * that did not run, and the code it runs when it loads. Types and comments do not count. A module that
 * now loads another one for the first time is the same only when loading that one just defines things.
 */
const PRODUCT = /^(?:(?:apps|packages)\/[^/]+\/(?:src|scripts)|scripts)\//u;
const TEST_CODE = /(?:^|\/)(?:test|fixtures)\//u;
const SOURCE_OF = new Map([
  [".js", [".ts", ".tsx", ".js"]],
  [".mjs", [".mts", ".mjs"]],
  [".cjs", [".cts", ".cjs"]],
]);

/** What Vite adds to an import without an extension, in its order. */
const ADDED = ["", ".mjs", ".js", ".mts", ".ts", ".tsx", "/index.js", "/index.ts", "/index.tsx"];

/** Whether a changed module counts by its parts; every other file counts by its bytes. */
export const countsByParts = (path) =>
  PRODUCT.test(path) && !TEST_CODE.test(path) && hasSourceParts(path);

const cause = (reason, detail) => ({ reason, detail });

/** A specifier's package name: `@scope/name/part` is `@scope/name`. */
const packageOf = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * The file that `specifier` names in `from`, or `null` when this cannot tell. `exists`: whether the
 * tree has a path. `entries`: from `workspaceEntries`.
 */
export function moduleAt(from, specifier, { entries, exists }) {
  const entry = entries.get(specifier);
  if (entry !== undefined) return exists(entry) ? entry : null;
  if (!specifier.startsWith(".")) return null;
  const path = join(dirname(from), specifier);
  const extension = /\.[cm]?js$/u.exec(path)?.[0];
  const candidates =
    extension === undefined
      ? ADDED.map((added) => path + added)
      : SOURCE_OF.get(extension).map((source) => path.slice(0, -extension.length) + source);
  return candidates.find(exists) ?? null;
}

/**
 * Where the tests read each workspace package from, by its import name, from the aliases of the
 * Vitest configuration. They are the setup, so a tree that changes them ends every proof anyway.
 */
export const workspaceEntries = (alias, root) =>
  new Map(Object.entries(alias).map(([name, path]) => [name, relative(root, path)]));

export class ModuleComparison {
  #trees;
  #entries;
  #before = new Map();
  #after = new Map();

  constructor({ trees, entries }) {
    this.#trees = trees;
    this.#entries = entries;
  }

  #parts(side, path) {
    const kept = side === "before" ? this.#before : this.#after;
    if (!kept.has(path)) {
      const text = side === "before" ? this.#trees.textBefore(path) : this.#trees.textAfter(path);
      kept.set(path, text === null ? null : sourceParts(path, text));
    }
    return kept.get(path);
  }

  #resolve(from, specifier) {
    return moduleAt(from, specifier, { entries: this.#entries, exists: this.#trees.existsAfter });
  }

  /** The first module that `from` would now load for the first time and that may do something. */
  #newlyLoaded(from, specifiers, { modules, packages }, seen = new Set()) {
    for (const specifier of specifiers) {
      if (specifier.startsWith("node:")) continue;
      const path = this.#resolve(from, specifier);
      if (path === null) {
        if (packages.has(packageOf(specifier))) continue;
        return specifier;
      }
      if (modules.has(path) || seen.has(path)) continue;
      seen.add(path);
      const parts = hasSourceParts(path) ? this.#parts("after", path) : null;
      if (parts === null || !parts.quiet) return path;
      const next = this.#newlyLoaded(path, parts.modules, { modules, packages }, seen);
      if (next !== null) return next;
    }
    return null;
  }

  /**
   * Why the changed module `path` may act otherwise for a test that loaded it, or `null`. `loaded`:
   * the repository modules and the packages that the test already loaded.
   */
  cause(path, loaded) {
    const before = this.#parts("before", path);
    const after = this.#parts("after", path);
    if (after === null) return cause("module_gone", path);
    for (const [name, text] of before.functions)
      if (after.functions.get(name) !== text) return cause("function_changed", `${path}:${name}`);
    if (before.load !== after.load) return cause("load_changed", path);
    for (const [name, origin] of before.exports)
      if (after.exports.get(name) !== origin) return cause("export_changed", `${path}:${name}`);
    for (const specifier of before.modules)
      if (!after.modules.has(specifier) && !this.#wasQuiet(path, specifier))
        return cause("import_gone", `${path}:${specifier}`);
    const added = [...after.modules].filter((specifier) => !before.modules.has(specifier));
    const loads = this.#newlyLoaded(path, added, loaded);
    return loads === null ? null : cause("new_module_runs", loads);
  }

  /** Whether a module that is no longer imported only defined things when it loaded. */
  #wasQuiet(from, specifier) {
    if (specifier.startsWith("node:")) return true;
    const path = this.#resolve(from, specifier);
    return path !== null && hasSourceParts(path) && this.#parts("after", path)?.quiet === true;
  }
}
