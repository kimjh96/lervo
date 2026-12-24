import { lstat, mkdtemp, open, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

import { placeIfFree } from "./file-placement.js";
import { transactionRoot } from "./materialization-journal.js";

const KEPT_PREFIX = "kept-save-";
/** Names the kept path, so a file that another program puts in the folder is not taken for a save. */
const RECORD_NAME = ".lervo-kept-save.json";

/** An older save of a file that was saved twice while Lervo was writing it. */
export interface KeptSave {
  /** The file it was saved to, relative to the repository root. */
  path: string;
  /** Where it is now, relative to the repository root. */
  keptAt: string;
}

/** Written before the save is placed, so a save that is in its folder always has its record. */
async function writeRecord(folder: string, path: string): Promise<void> {
  const handle = await open(resolve(folder, RECORD_NAME), "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify({ schemaVersion: 1, path })}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * The path the record names, or null when no record that names one inside the folder can be read,
 * whatever the reason. The caller then names every file, so one record that Lervo cannot open does
 * not hide the saves of its own folder or of the others.
 */
async function recordedPath(folder: string): Promise<string | null> {
  const text = await readFile(resolve(folder, RECORD_NAME), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as { schemaVersion?: unknown; path?: unknown } | null;
    if (record?.schemaVersion !== 1 || typeof record.path !== "string") return null;
    const inside = relative(folder, resolve(folder, record.path));
    const isInside = inside !== "" && inside.split(sep)[0] !== ".." && !isAbsolute(inside);
    return isInside ? inside : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

/**
 * The saves in one folder. Without a readable record every file counts: naming a file that is no
 * save is better than hiding a save.
 */
async function savesIn(folder: string): Promise<string[]> {
  const recorded = await recordedPath(folder);
  if (recorded !== null) return (await exists(resolve(folder, recorded))) ? [recorded] : [];
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, resolve(entry.parentPath, entry.name)))
    .filter((path) => path !== RECORD_NAME);
}

/**
 * Keeps a save outside the transaction, whose folder goes away. It keeps its repository path under
 * the folder, so the folder alone says which file it was, whoever looks and however late.
 */
export async function keepSave(root: string, file: string, path: string): Promise<KeptSave> {
  const state = dirname(transactionRoot(root));
  const folder = await mkdtemp(resolve(state, KEPT_PREFIX));
  await writeRecord(folder, path);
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
    // The folder's own time moves when another program adds a file, the record's does not.
    const record = resolve(folder, RECORD_NAME);
    const since = (await lstat((await exists(record)) ? record : folder)).mtime.toISOString();
    for (const path of await savesIn(folder))
      saves.push({ path, keptAt: relative(root, resolve(folder, path)), since });
  }
  return saves;
}
