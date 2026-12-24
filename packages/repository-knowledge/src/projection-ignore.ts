// The ignore file that keeps the generated pages out of Git (ADR-0927). It is generated with the
// pages and names itself, so Git never carries it, and the repository's own `.gitignore` is never a
// place Lervo writes to.
import { lstat, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { publicationIgnoreHeader } from "./structural-publication-ownership.js";

/** Whether the file at `path` is a person's: there, and without the header line Lervo writes. */
async function heldByPerson(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile()) return true;
    return !(await readFile(path, "utf8")).startsWith(`${publicationIgnoreHeader}\n`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The ignore file of one generation. It lists the exact pages, never the whole folder: a
 * publication root may also hold a person's documents, which must stay visible to Git. `null` when
 * the folder has an ignore file of a person's, or is the repository root, whose `.gitignore` is the
 * repository's own.
 */
export async function publicationIgnoreOutput(input: {
  root: string;
  publicationRoot: string;
  /** Every path this generation writes; those outside the publication root are left out. */
  outputPaths: readonly string[];
}): Promise<{ path: string; mediaType: "text/plain"; content: string } | null> {
  const folder = input.publicationRoot;
  if (folder === ".") return null;
  const path = posix.join(folder, ".gitignore");
  if (await heldByPerson(resolve(input.root, path))) return null;
  // Page names come from fixed slugs and numbers, so none holds a character Git reads as a pattern.
  const rules = [path, ...input.outputPaths]
    .filter((output) => output.startsWith(`${folder}/`))
    .map((output) => output.slice(folder.length))
    .sort();
  return {
    path,
    mediaType: "text/plain",
    content: `${[publicationIgnoreHeader, ...rules].join("\n")}\n`,
  };
}
