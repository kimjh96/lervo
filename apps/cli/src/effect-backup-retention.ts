import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import {
  backupsRoot,
  isBackupId,
  readManifest,
  within,
  writeManifest,
  type BackupEntry,
  type BackupManifest,
  type FileEntry,
} from "./effect-backup-manifest.js";

/**
 * Bounds what backups keep on disk; a moved derived-state tree keeps only its newest copy. A
 * sealed backup an announced undo names is kept for `EFFECT_BACKUP_RETENTION_DAYS` whatever the
 * count, and every notice names that date.
 */
const MAXIMUM_BACKUPS = 16;
const EFFECT_BACKUP_RETENTION_DAYS = 30;
const RETENTION_MILLISECONDS = EFFECT_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** The date until which a backup taken at `createdAt` keeps its announced undo working. */
export function effectBackupKeptUntil(createdAt: Date): string {
  return new Date(createdAt.getTime() + RETENTION_MILLISECONDS).toISOString().slice(0, 10);
}

/**
 * Keeps the newest backups; only the newest moved tree of each effect stays on disk. A sealed
 * backup younger than the retention window is never pruned, because a notice announced its undo.
 */
export async function pruneBackups(repositoryRoot: string, now: Date): Promise<void> {
  const root = backupsRoot(repositoryRoot);
  const manifests: Array<{
    id: string;
    createdAt: string;
    effect: string;
    moved: boolean;
    announced: boolean;
  }> = [];
  for (const id of await readdir(root).catch(() => [] as string[])) {
    if (!isBackupId(id)) continue;
    try {
      const manifest = await readManifest(repositoryRoot, id);
      manifests.push({
        id,
        createdAt: manifest.createdAt,
        effect: manifest.effect,
        moved: manifest.entries.some((entry) => entry.kind === "moved_directory"),
        announced:
          manifest.state === "sealed" &&
          now.getTime() - Date.parse(manifest.createdAt) < RETENTION_MILLISECONDS,
      });
    } catch {
      // An unreadable backup is kept for inspection rather than deleted blindly.
    }
  }
  manifests.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const movedSeen = new Set<string>();
  for (const [index, item] of manifests.entries()) {
    const supersededTree = item.moved && movedSeen.has(item.effect);
    if (item.moved) movedSeen.add(item.effect);
    // A moved derived-state tree's notice says the next reset replaces it.
    if (supersededTree || (index >= MAXIMUM_BACKUPS && !item.announced))
      await rm(resolve(root, item.id), { recursive: true, force: true });
  }
}

/**
 * Drops the derived-state preimages no restore can use any more (ADR-0916). A restore needs every
 * path to still hold what its effect wrote, so once a later effect wrote a derived path again, the
 * earlier preimage only takes space, and so does the preimage of a path its effect left as it was.
 * Derived state is rebuildable, so nothing is lost with them. Every other entry stays, and its undo
 * no longer waits on a projection Lervo has rewritten since. A `taken` backup may belong to a
 * running effect that still needs every byte to roll back, so it is left alone.
 */
export async function releaseSupersededDerivedState(repositoryRoot: string): Promise<void> {
  const root = backupsRoot(repositoryRoot);
  const state = resolveProjectPaths(repositoryRoot).state;
  const sealed: BackupManifest[] = [];
  for (const id of await readdir(root)) {
    if (!isBackupId(id)) continue;
    // An unreadable backup is kept for inspection, as `pruneBackups` keeps it.
    const manifest = await readManifest(repositoryRoot, id).catch(() => null);
    if (manifest?.state === "sealed") sealed.push(manifest);
  }
  sealed.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const lastWritten = new Map<string, string | null | undefined>();
  for (const manifest of sealed) {
    const { kept, released } = splitDerivedEntries(manifest.entries, state, lastWritten);
    for (const entry of manifest.entries)
      if (entry.kind === "file" && !lastWritten.has(entry.path))
        lastWritten.set(entry.path, entry.afterHash);
    if (released.length === 0) continue;
    const directory = resolve(root, manifest.backupId);
    // The manifest stops naming the bytes before they go, so a restore never misses a file.
    await writeManifest(directory, {
      ...manifest,
      entries: kept,
      releasedDerivedPaths: (manifest.releasedDerivedPaths ?? 0) + released.length,
    });
    for (const entry of released)
      if (entry.stored !== null) await rm(resolve(directory, entry.stored), { force: true });
  }
}

/** Splits off the derived entries whose preimage no restore can use; `lastWritten` is newer. */
function splitDerivedEntries(
  entries: readonly BackupEntry[],
  state: string,
  lastWritten: ReadonlyMap<string, string | null | undefined>,
): { kept: BackupEntry[]; released: FileEntry[] } {
  const kept: BackupEntry[] = [];
  const released: FileEntry[] = [];
  for (const entry of entries) {
    const useless =
      entry.kind === "file" &&
      within(state, entry.path) &&
      (entry.beforeHash === entry.afterHash ||
        (lastWritten.has(entry.path) && lastWritten.get(entry.path) !== entry.afterHash));
    if (useless) released.push(entry);
    else kept.push(entry);
  }
  return { kept, released };
}
