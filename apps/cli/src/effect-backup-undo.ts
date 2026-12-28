import { relative, resolve } from "node:path";

import {
  newerSavesSentence,
  readPathContent,
  undoPlannedWrites,
} from "@lervo/repository-knowledge";

import {
  deleteReleasedBackups,
  effectBackupUndoCommand,
  releaseEffectBackup,
  type EffectBackup,
} from "./effect-backup.js";
import {
  backupsRoot,
  bytesHash,
  readManifest,
  readPreimage,
  writeManifest,
  type FileEntry,
} from "./effect-backup-manifest.js";

const unneededBackupStaysText = (backupId: string): string =>
  ` Lervo could not delete the backup ${backupId}; it covers no change, and Lervo tries again with the next one.`;

const uncheckedBackupText = (backupId: string): string =>
  ` Lervo kept the backup ${backupId}, because it could not read which files the backup covers.`;

const neededBackupText = (backupId: string, paths: readonly string[], undo: string): string =>
  ` The backup ${backupId} holds the earlier content of ${paths.length} path(s): ${paths.join(", ")}. To get it back, move away what is there now, then run ${undo}.`;

/** Whether a file's earlier content, or the content the effect planned for it, stands there. */
async function holdsKnownContent(entry: FileEntry): Promise<boolean> {
  try {
    const content = await readPathContent(entry.path);
    if (content?.kind !== "file") return false;
    const held = bytesHash(content.bytes);
    return held === entry.beforeHash || held === entry.afterHash;
  } catch {
    // Not read, so not known: the backup stays.
    return false;
  }
}

/**
 * After a failed effect whose writes are no longer in place: one sentence when the backup still
 * holds content that its files do not, or null when it may go. The disk decides this, not what the
 * effect said. Planned bytes are another process's finished work, whose own backup covers it.
 */
async function neededBackupSentence(
  repositoryRoot: string,
  { backupId }: EffectBackup,
): Promise<string | null> {
  const manifest = await readManifest(repositoryRoot, backupId).catch(() => null);
  if (manifest === null) return uncheckedBackupText(backupId);
  const paths: string[] = [];
  for (const entry of manifest.entries)
    if (entry.kind === "file" && entry.beforeHash !== null && !(await holdsKnownContent(entry)))
      paths.push(relative(repositoryRoot, entry.path));
  if (paths.length === 0) return null;
  return neededBackupText(backupId, paths, effectBackupUndoCommand(backupId, repositoryRoot));
}

/** Adds what became of the backup to an effect's own error, which keeps its class and code. */
export function withBackupOutcome(error: unknown, outcome: string): unknown {
  if (error instanceof Error) error.message += outcome;
  return error;
}

/** Deletes a backup that covers no write; false when it is still on disk. */
async function deleteBackup(repositoryRoot: string, backupId: string): Promise<boolean> {
  if (!(await releaseEffectBackup(repositoryRoot, backupId))) return false;
  const undeleted = await deleteReleasedBackups(repositoryRoot);
  return !undeleted.some((left) => left.backupId === backupId || left.backupId === null);
}

/**
 * Ends an effect that failed with none of its writes in place. Its files are left alone, because
 * whatever they hold is someone else's, the planned bytes included. Its backup is deleted, unless
 * a file's earlier content is only there: a person can save over what the effect wrote before the
 * effect took it back. Answers the effect's error, which says so when the backup stays.
 */
export async function endBackupWithoutWrites(
  repositoryRoot: string,
  backup: EffectBackup,
  error: unknown,
): Promise<unknown> {
  const needed = await neededBackupSentence(repositoryRoot, backup);
  if (needed !== null) return withBackupOutcome(error, needed);
  const deleted = await deleteBackup(repositoryRoot, backup.backupId);
  return deleted ? error : withBackupOutcome(error, unneededBackupStaysText(backup.backupId));
}

/**
 * Puts a failed effect's files back from its backup, one path at a time. Answers what to tell about
 * the paths it left alone because they hold a save made meanwhile, and where their earlier content
 * is; nothing when every path is back. Unlike `lervo state restore`, which someone
 * runs to undo a finished effect and which changes nothing on a conflict, a failed effect must not
 * leave its other files half applied. The backup stays usable while a path is left alone.
 */
export async function undoFailedEffect(
  repositoryRoot: string,
  backup: EffectBackup,
): Promise<string> {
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
  if (newer.length > 0)
    return newerSavesSentence(newer) + ((await neededBackupSentence(repositoryRoot, backup)) ?? "");
  await writeManifest(directory, { ...manifest, state: "restored" });
  return "";
}
