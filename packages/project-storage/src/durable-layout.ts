import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { inspectExistingEventStore, storeMoveMarkerPath } from "@lervo/event-store-sqlite";
import type { LervoProjectPaths } from "@lervo/project";

import { ProjectStorageError } from "./types.js";

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function moveLegacyEntry(source: string, target: string): Promise<void> {
  const [sourceExists, targetExists] = await Promise.all([exists(source), exists(target)]);
  if (!sourceExists) return;
  if (targetExists) {
    throw new ProjectStorageError(
      "storage_layout_invalid",
      `Both legacy and durable Lervo data exist for ${target}. Refusing to overwrite either copy.`,
    );
  }
  const sourceStats = await lstat(source);
  if (sourceStats.isSymbolicLink()) {
    throw new ProjectStorageError(
      "storage_layout_invalid",
      `Legacy Lervo data ${source} cannot be a symbolic link.`,
    );
  }
  await rename(source, target);
}

async function moveLegacyDatabase(source: string, target: string): Promise<void> {
  for (const suffix of DATABASE_SUFFIXES)
    await moveLegacyEntry(`${source}${suffix}`, `${target}${suffix}`);
}

async function containsFile(root: string): Promise<boolean> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new ProjectStorageError(
        "storage_layout_invalid",
        `Legacy Lervo data ${resolve(root, entry.name)} cannot be a symbolic link.`,
      );
    }
    if (entry.isFile()) return true;
    if (!entry.isDirectory()) {
      throw new ProjectStorageError(
        "storage_layout_invalid",
        `Legacy Lervo data ${resolve(root, entry.name)} has an unsupported entry type.`,
      );
    }
    if (await containsFile(resolve(root, entry.name))) return true;
  }
  return false;
}

async function reconcileEmptyDirectoryCopy(source: string, target: string): Promise<void> {
  if (!(await exists(source)) || !(await exists(target))) return;
  const [sourceStats, targetStats] = await Promise.all([lstat(source), lstat(target)]);
  if (
    !sourceStats.isDirectory() ||
    sourceStats.isSymbolicLink() ||
    !targetStats.isDirectory() ||
    targetStats.isSymbolicLink()
  )
    return;
  const [sourceHasFiles, targetHasFiles] = await Promise.all([
    containsFile(source),
    containsFile(target),
  ]);
  if (!sourceHasFiles) await rm(source, { recursive: true });
  else if (!targetHasFiles) {
    await rm(target, { recursive: true });
    await rename(source, target);
  }
}

async function reconcileEmptyEventStoreCopy(
  source: string,
  target: string,
  projectId: string,
): Promise<void> {
  if (!(await exists(source)) || !(await exists(target))) return;
  try {
    const sourceStore = await inspectExistingEventStore({ path: source, projectId });
    if (sourceStore.eventCount === 0) {
      await rm(source);
      return;
    }
    const targetStore = await inspectExistingEventStore({ path: target, projectId });
    if (targetStore.eventCount === 0) {
      await rm(target);
      await rename(source, target);
    }
  } catch (error) {
    throw new ProjectStorageError(
      "storage_layout_invalid",
      "Legacy and durable event stores could not be reconciled as one verified empty compatibility copy.",
      { cause: error },
    );
  }
}

const DATABASE_SUFFIXES = ["", "-wal", "-shm"] as const;
const LEGACY_EVENT_DATABASE = "events.sqlite";
const LEGACY_DIRECTORIES = ["cas", "workforce"] as const;
const LEGACY_DATABASES = ["policy.sqlite", "remote-command-replay.sqlite"] as const;
/** Every name in the state tree that durable records had before the data boundary. */
const LEGACY_ENTRIES: ReadonlySet<string> = new Set([
  ...LEGACY_DIRECTORIES,
  ...[LEGACY_EVENT_DATABASE, ...LEGACY_DATABASES].flatMap((name) =>
    DATABASE_SUFFIXES.map((suffix) => `${name}${suffix}`),
  ),
]);

/** The state tree's entries; a repository that never opened its storage has no state tree. */
async function stateEntries(state: string): Promise<string[]> {
  try {
    return await readdir(state);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Whether the project ever got a store: its event database, durable records an older release left
 * in the state tree, or the marker of a store that moved to another checkout.
 */
export async function hasProjectStore(paths: LervoProjectPaths): Promise<boolean> {
  return (
    (await exists(paths.eventDatabase)) ||
    (await exists(storeMoveMarkerPath(paths.eventDatabase))) ||
    (await stateEntries(paths.state)).some((name) => LEGACY_ENTRIES.has(name))
  );
}

/**
 * Moves pre-data-boundary durable records out of the deletable state tree, and says whether it
 * found any. Each rename is atomic and the sequence is restartable after interruption. Every
 * opening of the storage asks, so one listing of the state tree answers when nothing is left.
 */
export async function migrateLegacyDurableState(
  paths: LervoProjectPaths,
  projectId: string,
): Promise<boolean> {
  if (!(await readdir(paths.state)).some((name) => LEGACY_ENTRIES.has(name))) return false;
  await mkdir(paths.data, { recursive: true, mode: 0o700 });
  const legacyDatabase = resolve(paths.state, LEGACY_EVENT_DATABASE);
  await reconcileEmptyEventStoreCopy(legacyDatabase, paths.eventDatabase, projectId);
  for (const name of LEGACY_DIRECTORIES)
    await reconcileEmptyDirectoryCopy(resolve(paths.state, name), paths[name]);
  await moveLegacyDatabase(legacyDatabase, paths.eventDatabase);
  for (const name of LEGACY_DIRECTORIES)
    await moveLegacyEntry(resolve(paths.state, name), paths[name]);
  for (const name of LEGACY_DATABASES)
    await moveLegacyDatabase(resolve(paths.state, name), resolve(paths.data, name));
  return true;
}
