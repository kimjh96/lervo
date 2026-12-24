import { lstat, mkdtemp, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

import { placeIfFree } from "./file-placement.js";
import { transactionRoot } from "./materialization-journal.js";

const KEPT_PREFIX = "kept-save-";

/** An older save of a file that was saved twice while Lervo was writing it. */
export interface KeptSave {
  /** The file it was saved to, relative to the repository root. */
  path: string;
  /** Where it is now, relative to the repository root. */
  keptAt: string;
}

/**
 * Keeps a save outside the transaction, whose folder goes away. It keeps its repository path under
 * the folder, so the folder alone says which file it was, whoever looks and however late.
 */
export async function keepSave(root: string, file: string, path: string): Promise<KeptSave> {
  const state = dirname(transactionRoot(root));
  const folder = await mkdtemp(resolve(state, KEPT_PREFIX));
  const kept = resolve(folder, path);
  await placeIfFree(file, kept);
  for (let parent = dirname(kept); parent !== state; parent = dirname(parent))
    await syncDirectory(parent);
  await syncDirectory(state);
  await syncDirectory(dirname(file));
  return { path, keptAt: relative(root, kept) };
}

/** Every kept save that nobody has taken away yet, with the time it was kept. */
export async function listKeptSaves(
  repositoryRoot: string,
): Promise<(KeptSave & { since: string })[]> {
  const root = resolve(repositoryRoot);
  const state = dirname(transactionRoot(root));
  const names = await readdir(state).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const saves: (KeptSave & { since: string })[] = [];
  for (const name of names.filter((item) => item.startsWith(KEPT_PREFIX)).sort()) {
    const folder = resolve(state, name);
    const since = (await lstat(folder)).mtime.toISOString();
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const file = resolve(entry.parentPath, entry.name);
      saves.push({ path: relative(folder, file), keptAt: relative(root, file), since });
    }
  }
  return saves;
}
