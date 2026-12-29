// Which test files a changed source file is tried against (ADR-1090).
import { basename, dirname, extname } from "node:path";

/** More tests than this make one trial slow; the report says how many were left out. */
export const MOST_TEST_FILES = 12;
const IMPORTS_IT = 4;
const CHANGED_WITH_IT = 2;
const NAMES_IT = 1;

const packageOf = (path) => path.split("/").slice(0, 2).join("/");
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

function importOf(file) {
  const name = literal(basename(file, extname(file)));
  const folder = literal(basename(dirname(file)));
  return new RegExp(`["'](?:[^"'\\n]*/)?${folder}/${name}(?:\\.[a-z]+)?["']`, "u");
}

/**
 * The tests of `file`: those that import it or name something it exports, and those of its package
 * that changed with it. Tests that import it come first, then changed ones.
 */
export function testsOf({ file, names, tests, changedTests }) {
  const imports = importOf(file);
  // A name can begin or end with a dollar sign, which is no word character.
  const named =
    names.length === 0
      ? null
      : new RegExp(`(?<![\\w$])(?:${names.map(literal).join("|")})(?![\\w$])`, "u");
  const changed = new Set(changedTests);
  const ranked = [];
  for (const [path, text] of tests) {
    const about =
      (imports.test(text) ? IMPORTS_IT : 0) + (named?.test(text) === true ? NAMES_IT : 0);
    const beside = changed.has(path) && packageOf(path) === packageOf(file);
    if (about > 0 || beside)
      ranked.push({ path, rank: about + (changed.has(path) ? CHANGED_WITH_IT : 0) });
  }
  ranked.sort((left, right) => right.rank - left.rank);
  return {
    tests: ranked.slice(0, MOST_TEST_FILES).map(({ path }) => path),
    leftOut: ranked.slice(MOST_TEST_FILES).length,
  };
}
