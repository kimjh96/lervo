import { dirname, join, relative } from "node:path/posix";

import { hasSourceParts, sourcePartName, sourceParts } from "./ci-proof-source-parts.mjs";

/**
 * Whether a module that a test ran is still the same for that test (ADR-1183, decision 1): the
 * functions the test ran there, and the code the module runs when it loads. A module that now
 * loads another one for the first time is the same only when loading that one just defines things.
 */
const PRODUCT = /^(?:(?:apps|packages)\/[^/]+\/(?:src|scripts)|scripts)\//u;
const TEST_CODE = /(?:^|\/)(?:test|fixtures)\//u;
const SOURCE_OF = new Map([
  [".js", [".ts", ".tsx", ".js"]],
  [".mjs", [".mts", ".mjs"]],
  [".cjs", [".cts", ".cjs"]],
]);
/** Vite gives every module a getter of this name for each thing it exports. */
const EXPORT_GETTER = "get";

/** Whether a changed module counts by its functions; every other file counts by its bytes. */
export const countsByFunctions = (path) =>
  PRODUCT.test(path) && !TEST_CODE.test(path) && hasSourceParts(path);

const cause = (reason, detail) => ({ reason, detail });

/** A specifier's package name: `@scope/name/part` is `@scope/name`. */
const packageOf = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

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

  /** The repository file a specifier names in the later tree, or `null` when this cannot tell. */
  #resolve(from, specifier) {
    const entry = this.#entries.get(specifier);
    if (entry !== undefined) return this.#trees.existsAfter(entry) ? entry : null;
    if (!specifier.startsWith(".")) return null;
    const path = join(dirname(from), specifier);
    const extension = /\.[cm]?js$/u.exec(path)?.[0];
    const candidates =
      extension === undefined
        ? [path]
        : SOURCE_OF.get(extension).map((source) => path.slice(0, -extension.length) + source);
    return candidates.find((candidate) => this.#trees.existsAfter(candidate)) ?? null;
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
   * Why the changed module `path` may act otherwise for a test that ran the functions `ran` in it,
   * or `null`. `loaded`: the repository modules and the packages that the test already loaded.
   */
  cause(path, ran, loaded) {
    const before = this.#parts("before", path);
    const after = this.#parts("after", path);
    const names = ran.map(sourcePartName).filter((name) => name !== null);
    if (after === null) return cause("module_gone", path);
    for (const name of names) {
      const text = before.functions.get(name);
      if (text === undefined && name === EXPORT_GETTER) continue;
      // A function that ran and is not found in the source could be any of it.
      if (text === undefined) return cause("function_unknown", `${path}:${name}`);
      if (after.functions.get(name) !== text) return cause("function_changed", `${path}:${name}`);
    }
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
