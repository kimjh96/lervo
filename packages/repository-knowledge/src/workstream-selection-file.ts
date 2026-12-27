import { lstat, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { removeAbandonedStagedFiles, replaceFile } from "@lervo/filesystem-durability";

import { RepositoryKnowledgeError } from "./types.js";

const MAXIMUM_BYTES = 64 * 1024;

/**
 * A local workstream selection file's text, or null when it does not exist. A file that is not a
 * small regular file fails closed, so a planted link never steers the selection.
 */
export async function readWorkstreamSelectionFile(
  repositoryRoot: string,
  path: string,
  description: string,
): Promise<string | null> {
  try {
    const target = resolve(repositoryRoot, path);
    const stats = await lstat(target);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAXIMUM_BYTES)
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        `The ${description} are not a safe regular file.`,
      );
    return await readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Replaces a local workstream selection file atomically, readable by its owner only. Writers in one
 * process or several never share a staged file. The folder holds a fixed few files, so each write
 * also removes what a killed one left there.
 */
export async function writeWorkstreamSelectionFile(
  repositoryRoot: string,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const target = resolve(repositoryRoot, path);
  const directory = dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The workstream projection directory is unsafe.",
    );
  await removeAbandonedStagedFiles(directory);
  await replaceFile(target, content, { syncDirectory: false });
}
