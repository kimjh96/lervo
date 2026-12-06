// The token file and the outputs generated from it, named in one place for the generator and the
// stale-output test. Paths are relative to the package root.
import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** The package's root, which every path below is relative to. */
export const PACKAGE_ROOT = resolve(import.meta.dirname, "..");

/** The token file, the one source of design values. */
export const TOKEN_FILE = "tokens.json";

/** The outputs generated from the token file, each by the renderer that writes it. */
export const TOKEN_OUTPUTS = {
  css: "src/tokens.css",
  motion: "src/motion/motion.ts",
  sizes: "src/sizes/sizes.ts",
};

/** The failure of a file the token build reads or writes that is gone. */
export const missingFile = (file) =>
  `${file}: named by the token build but missing; move the build with it`;

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The failures of the outputs under `root` that are gone, in order. */
export async function missingOutputs(root) {
  const missing = [];
  for (const file of Object.values(TOKEN_OUTPUTS))
    if (!(await exists(join(root, file)))) missing.push(missingFile(file));
  return missing;
}

/** The tokens under `root`; it rejects with a named failure when the token file is gone. */
export async function readTokens(root) {
  try {
    return JSON.parse(await readFile(join(root, TOKEN_FILE), "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    throw new Error(missingFile(TOKEN_FILE), { cause: error });
  }
}
