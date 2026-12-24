// The ignore file that keeps the generated pages out of Git (ADR-0927). It is generated with the
// pages and names itself, so Git never carries it, and the repository's own `.gitignore` is never a
// place Lervo writes to.
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";

import { describeKnowledgeMaterializationOwner } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import {
  publicationIgnoreHeader,
  structuralPublicationHeader,
} from "./structural-publication-ownership.js";

const IGNORE_FILE_MODE = 0o644;

/** Whether the file at `path` is a person's: there, and without the header line Lervo writes. */
async function heldByPerson(path: string, header: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isFile()) return true;
    const line = Buffer.from(`${header}\n`);
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const first = Buffer.alloc(line.byteLength);
      const { bytesRead } = await handle.read(first, 0, line.byteLength, 0);
      return !first.subarray(0, bytesRead).equals(line);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

/** The rules whose place holds a person's text, in the ignore file's own spelling. */
async function personHeldRules(
  root: string,
  folder: string,
  rules: readonly string[],
): Promise<string[]> {
  const held = await Promise.all(
    rules.map((rule) =>
      heldByPerson(resolve(root, posix.join(folder, rule)), structuralPublicationHeader),
    ),
  );
  return rules.filter((_, index) => held[index]);
}

/** Lervo's ignore file as it is on disk, or `null` when there is none of Lervo's to keep right. */
async function writtenIgnoreFile(root: string) {
  const { publicationRoot: folder } = await loadRepositoryKnowledgePolicy(root);
  if (folder === ".") return null;
  const path = resolve(root, folder, ".gitignore");
  if (await heldByPerson(path, publicationIgnoreHeader)) return null;
  const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (content === null) return null;
  const pages = content.split("\n").filter((line) => line.startsWith("/") && line.endsWith(".md"));
  return { path, content, held: await personHeldRules(root, folder, pages) };
}

/**
 * The listed pages whose place now holds a person's text. Git does not show a change to an ignored
 * file, so a fence that must notice one reads this.
 */
export async function personHeldPublicationPages(repositoryRoot: string): Promise<string[]> {
  return (await writtenIgnoreFile(resolve(repositoryRoot)))?.held ?? [];
}

/**
 * Takes the pages a person replaced off the ignore file, so Git shows them and protects them. It
 * runs on its own, ahead of any plan: such a page is a conflict that blocks the plan which would
 * write the file again (ADR-0927). A running or interrupted materialization owns the file, so the
 * list is left to the next check.
 */
export async function showPersonHeldPublicationPages(repositoryRoot: string): Promise<string[]> {
  const root = resolve(repositoryRoot);
  const file = await writtenIgnoreFile(root);
  if (file === null || file.held.length === 0) return [];
  if ((await describeKnowledgeMaterializationOwner({ repositoryRoot: root })).state !== "none")
    return [];
  const held = new Set(file.held);
  const content = file.content.split("\n").filter((line) => !held.has(line));
  // The person may have taken the ignore file over too since it was read.
  if (await heldByPerson(file.path, publicationIgnoreHeader)) return [];
  await replaceFile(file.path, content.join("\n"), { mode: IGNORE_FILE_MODE });
  return file.held;
}

/**
 * The ignore file of one generation. It lists the exact pages, never the whole folder and never
 * a page a person replaced: a person's documents must stay visible to Git. `null` when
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
  if (await heldByPerson(resolve(input.root, path), publicationIgnoreHeader)) return null;
  // Page names come from fixed slugs and numbers, so none holds a character Git reads as a pattern.
  const pages = input.outputPaths
    .filter((output) => output.startsWith(`${folder}/`))
    .map((output) => output.slice(folder.length));
  const held = new Set(await personHeldRules(input.root, folder, pages));
  const rules = ["/.gitignore", ...pages.filter((page) => !held.has(page))].sort();
  return {
    path,
    mediaType: "text/plain",
    content: `${[publicationIgnoreHeader, ...rules].join("\n")}\n`,
  };
}
