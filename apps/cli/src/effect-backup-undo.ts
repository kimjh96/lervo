import { relative, resolve } from "node:path";

import { undoPlannedWrites } from "@lervo/repository-knowledge";

import { deleteReleasedBackups, releaseEffectBackup, type EffectBackup } from "./effect-backup.js";
import {
  backupsRoot,
  readManifest,
  readPreimage,
  writeManifest,
} from "./effect-backup-manifest.js";

const unneededBackupStaysText = (backupId: string): string =>
  ` Lervo could not delete the backup ${backupId}; it covers no change, and Lervo tries again with the next one.`;

/** Deletes a backup that covers no write; false when it is still on disk. */
async function deleteBackup(repositoryRoot: string, backupId: string): Promise<boolean> {
  if (!(await releaseEffectBackup(repositoryRoot, backupId))) return false;
  const undeleted = await deleteReleasedBackups(repositoryRoot);
  return !undeleted.some((left) => left.backupId === backupId || left.backupId === null);
}

/**
 * Ends an effect that failed with none of its writes in place. Its files are left alone, because
 * whatever they hold is someone else's, the planned bytes included. Its backup covers no write, so
 * it is deleted, and the effect's error says so when it stays.
 */
export async function dropBackupWithoutWrites(
  repositoryRoot: string,
  { backupId }: EffectBackup,
  error: unknown,
): Promise<void> {
  if (!(await deleteBackup(repositoryRoot, backupId)) && error instanceof Error)
    error.message += unneededBackupStaysText(backupId);
}

/**
 * Puts a failed effect's files back from its backup, one path at a time, and answers the paths it
 * left alone because they hold a save made meanwhile. Unlike `lervo state restore`, which someone
 * runs to undo a finished effect and which changes nothing on a conflict, a failed effect must not
 * leave its other files half applied. The backup stays usable while a path is left alone.
 */
export async function undoFailedEffect(
  repositoryRoot: string,
  backup: EffectBackup,
): Promise<string[]> {
  const manifest = await readManifest(repositoryRoot, backup.backupId);
  const directory = resolve(backupsRoot(repositoryRoot), backup.backupId);
  const files = [];
  for (const entry of manifest.entries) {
    if (entry.kind !== "file") continue;
    const bytes = await readPreimage(directory, entry, new Uint8Array());
    files.push({
      path: relative(repositoryRoot, entry.path),
      written: entry.afterHash ?? null,
      before: bytes === null ? null : { kind: "file" as const, bytes, mode: entry.mode ?? 0o644 },
    });
  }
  const newer = await undoPlannedWrites(repositoryRoot, files);
  if (newer.length === 0) await writeManifest(directory, { ...manifest, state: "restored" });
  return newer;
}
