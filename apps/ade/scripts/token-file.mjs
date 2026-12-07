// The design token file as the ADE checks read it: through `@lervo/design-tokens`'s exported
// `tokens.json`, named in one place, so a move of the token file changes no check (ADR-0742). A
// missing file fails the reader with the same words a check uses for any file it names.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { missingNamed } from "./named-files.mjs";

/** The token file, the one source of design values, relative to the repository root. */
export const TOKEN_FILE = relative(
  REPOSITORY_ROOT,
  createRequire(import.meta.url).resolve("@lervo/design-tokens/tokens.json"),
);

const missing = (error, file, check) => {
  if (error?.code !== "ENOENT") return error;
  return new Error(missingNamed(file, check), { cause: error });
};

/** The tokens under `root`, read for `check`; it rejects with a named violation when the file is gone. */
export async function readTokens(root, check) {
  try {
    return JSON.parse(await readFile(join(root, TOKEN_FILE), "utf8"));
  } catch (error) {
    throw missing(error, TOKEN_FILE, check);
  }
}

/** The tokens under `root`, read for `check` while a module loads; it throws when the file is gone. */
export function readTokensSync(root, check) {
  try {
    return JSON.parse(readFileSync(join(root, TOKEN_FILE), "utf8"));
  } catch (error) {
    throw missing(error, TOKEN_FILE, check);
  }
}
