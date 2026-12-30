import { readdir } from "node:fs/promises";

import { resolveProjectPaths } from "@lervo/project";

import { hasProjectStore } from "./durable-layout.js";

/** What a folder holds of a project's durable records, seen without opening or making any. */
export interface ProjectStorePresence {
  /** An event store, one an older release left, or the marker of one that moved. */
  store: boolean;
  /** Files in the content store, which are written only beside an event store. */
  content: boolean;
}

/** Whether the folder or one below it holds anything that is not a folder. */
async function holdsEntry(folder: string): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (entries.some((entry) => !entry.isDirectory())) return true;
  for (const entry of entries) if (await holdsEntry(`${folder}/${entry.name}`)) return true;
  return false;
}

/** Looks at the folder's durable records and changes nothing. */
export async function inspectProjectStore(root: string): Promise<ProjectStorePresence> {
  const paths = resolveProjectPaths(root);
  const [store, content] = await Promise.all([hasProjectStore(paths), holdsEntry(paths.cas)]);
  return { store, content };
}
