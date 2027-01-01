// The modules that a test may still load after the moment its record shows (ADR-1228). A test can end
// while an `import()` that it started still loads one module after the other, and how far that came
// differs from run to run. So a change to a file counts when something the test loaded leads to it
// through an `import()`, although this run had not loaded it.
import { countsByParts, moduleAt } from "./ci-proof-modules.mjs";

const CODE = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs"];
/** A line that names a module to load, or the name alone where a call is broken over lines. */
const NAMES_A_MODULE =
  "from ['\"]|^import ['\"]|require\\(['\"]|import\\(['\"`]|^ +['\"`][^'\"`]+['\"`],?$";
const AT_ONCE = /(?:\bfrom |^import |\brequire\()['"]([^'"]+)['"]/u;
const LATE = /(?:(?<!typeof )\bimport\(|^ +)['"`]([^'"`]+)['"`](?:\)|,?$)/u;
const TYPES_ALONE = /^(?:import|export) type /u;

/**
 * `changedFor(inputs)`: a changed file that is not among the `inputs` of a test although one of them
 * may load it late, or `null`. `comparison` tells a changed module from one with other types only.
 */
export function createLateImports({ trees, entries, comparison }) {
  const nothing = { modules: new Set(), packages: new Set() };
  const acts = (path) =>
    trees.existsBefore(path) && (!countsByParts(path) || comparison.cause(path, nothing) !== null);
  /** Read for the first test that asks. */
  let places;

  /** Who loads each module, at once and late: two times `Map<module, Set<module>>`. */
  function readImporters() {
    const atOnce = new Map();
    const late = new Map();
    const add = (importers, from, specifier) => {
      const path = moduleAt(from, specifier, { entries, exists: trees.existsBefore });
      if (path === null) return;
      if (!importers.has(path)) importers.set(path, new Set());
      importers.get(path).add(from);
    };
    for (const [from, line] of trees.linesBefore(NAMES_A_MODULE, CODE)) {
      if (TYPES_ALONE.test(line)) continue;
      const [, first] = AT_ONCE.exec(line) ?? [];
      const [, later] = LATE.exec(line) ?? [];
      if (first !== undefined) add(atOnce, from, first);
      else if (later !== undefined) add(late, from, later);
    }
    return { atOnce, late };
  }

  /**
   * The changed files, and for each module a number whose bit `n` says that its `import()` leads to the
   * file `n`. Thousands of tests ask about thousands of modules each, so none walks the imports again.
   */
  function findPlaces() {
    const changed = trees.changed.filter(acts);
    const leadsTo = new Map();
    if (changed.length === 0) return { changed, leadsTo };
    const { atOnce, late } = readImporters();
    for (const [index, path] of changed.entries()) {
      const bit = 1n << BigInt(index);
      const leading = new Set([path]);
      for (const each of leading) {
        for (const importer of atOnce.get(each) ?? []) leading.add(importer);
        for (const caller of late.get(each) ?? []) {
          leading.add(caller);
          leadsTo.set(caller, (leadsTo.get(caller) ?? 0n) | bit);
        }
      }
    }
    return { changed, leadsTo };
  }

  return {
    changedFor(inputs) {
      places ??= findPlaces();
      const { changed, leadsTo } = places;
      let reached = 0n;
      if (leadsTo.size > 0) for (const input of inputs) reached |= leadsTo.get(input) ?? 0n;
      const isReached = (index) => ((reached >> BigInt(index)) & 1n) === 1n;
      return changed.find((path, index) => isReached(index) && !inputs.has(path)) ?? null;
    },
  };
}
