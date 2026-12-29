// The changed source files of a branch, each with its removable parts and the tests to try them
// against (ADR-1090).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { changedSince, isTestFile } from "./changed-lines.mjs";
import { changedParts, exportedNames } from "./changed-parts.mjs";
import { testsOf } from "./part-tests.mjs";

/** The text of every test file, by path. Git still lists one the checkout deleted; it is left out. */
async function testTexts(git, textOf, changedTests) {
  const listed = (await git("ls-files", "-z")).split("\0").filter(isTestFile);
  const read = await Promise.all(
    [...new Set([...listed, ...changedTests])].map(async (path) => {
      try {
        return [path, await textOf(path)];
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    }),
  );
  return new Map(read.filter((entry) => entry !== null));
}

/** What to try of the change since `base`, in the files whose path holds one of `paths`. */
export async function partsToTry({ git, root, base, paths }) {
  const textOf = (path) => readFile(resolve(root, path), "utf8");
  const change = await changedSince(git, base);
  const tests = await testTexts(git, textOf, change.tests);
  const files = [];
  for (const [file, lines] of change.product) {
    if (!paths.some((part) => file.includes(part))) continue;
    const text = await textOf(file);
    const parts = changedParts(file, text, lines);
    if (parts.length === 0) continue;
    const names = exportedNames(file, text);
    files.push({
      file,
      text,
      parts,
      ...testsOf({ file, names, tests, changedTests: change.tests }),
    });
  }
  return { files, notInGit: change.notInGit };
}
