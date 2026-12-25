import { readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { backupsRoot, isBackupId, readManifest } from "./effect-backup-manifest.js";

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

/** A released backup's folder on its way out; no backup ID ends like this. */
const RELEASED_SUFFIX = ".released";

/**
 * Deletes a backup nobody was given an undo for (ADR-0933). The rename comes first, so the backup
 * is either whole or gone: false means it could not be released and still works. A folder whose
 * deletion fails after the rename is deleted by a later prune.
 */
export async function releaseEffectBackup(
  repositoryRoot: string,
  backupId: string,
): Promise<boolean> {
  const directory = resolve(backupsRoot(repositoryRoot), backupId);
  const released = `${directory}${RELEASED_SUFFIX}`;
  try {
    await rename(directory, released);
  } catch {
    return false;
  }
  await removeReleased(released);
  return true;
}

/** Best effort: the backup is already gone, and the next prune tries the folder again. */
async function removeReleased(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(() => undefined);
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
    if (id.endsWith(RELEASED_SUFFIX) && isBackupId(id.slice(0, -RELEASED_SUFFIX.length)))
      await removeReleased(resolve(root, id));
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
