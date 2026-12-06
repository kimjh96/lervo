// The design token file and its generated outputs, named in one place for every ADE check and
// generator that reads them, so the design system's move (ADR-0742) changes one path. A missing
// file fails the reader with the same words a check uses for any file it names.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { missingNamed } from "./named-files.mjs";

/** The ADE's root, which every path below is relative to. */
export const ADE_ROOT = resolve(import.meta.dirname, "..");

/** The token file, the one source of design values. */
export const TOKEN_FILE = "src/design/tokens.json";

/** The outputs generated from the token file, each by the renderer that writes it. */
export const TOKEN_OUTPUTS = {
  css: "src/design/generated/tokens.css",
  motion: "src/design/generated/motion.ts",
  sizes: "src/design/generated/sizes.ts",
};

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
