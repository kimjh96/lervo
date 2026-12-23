// Which paths Prettier leaves alone, read once for a whole run. `prettier.getFileInfo` given an
// `ignorePath` reads and compiles that file again for every path it is asked about, and
// `.prettierignore` holds the frozen list, so the check's time grew with files times listed paths.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import ignore from "ignore";

import { PRETTIER_IGNORE } from "./frozen-format-list.mjs";

/** The test Prettier applies: `.prettierignore` when there is one, and every `node_modules`. */
export async function readFormatIgnore(repositoryRoot) {
  const listed = await readFile(resolve(repositoryRoot, PRETTIER_IGNORE), "utf8").catch((error) => {
    if (error?.code === "ENOENT") return "";
    throw error;
  });
  const patterns = ignore().add(`${listed}\nnode_modules`);
  return (path) => patterns.checkIgnore(path).ignored;
}
