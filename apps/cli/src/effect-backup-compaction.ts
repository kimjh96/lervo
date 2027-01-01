import { lstat, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { CommandFailure, errorCode } from "./command-error-output.js";
import { encodeDelta } from "./effect-backup-delta.js";
import {
  backupsRoot,
  bytesHash,
  isBackupId,
  readManifest,
  readPreimage,
  writeManifest,
  type BackupEntry,
  type BackupManifest,
  type FileEntry,
} from "./effect-backup-manifest.js";
import { withHostProcessLock } from "./host-process-lock.js";

/** How many backups one effect shrinks, so a backlog never makes a single command slow. */
const MAXIMUM_COMPACTED_BACKUPS = 8;
/** A smaller whole copy stays as it is. */
const MINIMUM_COMPACTED_BYTES = 64 * 1024;
/** What a pass writes or replaces: a whole copy, its difference, or one it had not finished. */
const COPY_NAME = /^file-\d+(?:\.delta(?:\.next)?)?$/u;

/** A backup that keeps its whole copies because shrinking it failed; its undo still works. */
export interface UncompactedBackup {
  /** Null when no backup was looked at: they could not be listed, or another pass is running. */
  backupId: string | null;
  code: string;
}

/** Finds the content an effect wrote, or null when no copy of it is left. */
type FindWritten = (entry: FileEntry) => Promise<Uint8Array | null>;

async function readIfPresent(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Reads every sealed backup, oldest first. An unreadable one is kept for inspection. */
async function sealedBackups(repositoryRoot: string): Promise<BackupManifest[]> {
  const sealed: BackupManifest[] = [];
  for (const id of await readdir(backupsRoot(repositoryRoot))) {
    if (!isBackupId(id)) continue;
    const manifest = await readManifest(repositoryRoot, id).catch(() => null);
    if (manifest?.state === "sealed") sealed.push(manifest);
  }
  return sealed.sort((left, right) => inOneOrder(left.createdAt, right.createdAt));
}

/**
 * What an effect wrote is still in the file, or a later effect copied it before writing over it.
 * That copy is whole while the oldest backup is always shrunk first.
 */
function writtenContent(root: string, sealed: readonly BackupManifest[]): FindWritten {
  const copies = new Map<string, string>();
  for (const { backupId, entries } of sealed)
    for (const entry of entries)
      if (entry.kind === "file" && entry.stored !== null)
        copies.set(`${entry.path}\0${entry.beforeHash}`, resolve(root, backupId, entry.stored));
  return async ({ path, afterHash }) => {
    if (afterHash === null) return new Uint8Array();
    const copy = copies.get(`${path}\0${afterHash}`);
    for (const candidate of copy === undefined ? [path] : [copy, path]) {
      const bytes = await readIfPresent(candidate);
      if (bytes !== null && bytesHash(bytes) === afterHash) return bytes;
    }
    return null;
  };
}

/** Writes one whole copy's difference and proves it gives the copy back; null leaves it whole. */
async function compactedEntry(
  directory: string,
  entry: FileEntry,
  findWritten: FindWritten,
): Promise<FileEntry | null> {
  if (entry.stored === null || entry.afterHash === undefined) return null;
  const whole = resolve(directory, entry.stored);
  if ((await stat(whole)).size < MINIMUM_COMPACTED_BYTES) return null;
  const written = await findWritten(entry);
  if (written === null) return null;
  const compacted: FileEntry = { ...entry, stored: null, delta: `${entry.stored}.delta` };
  const path = resolve(directory, `${entry.stored}.delta`);
  await writeFile(`${path}.next`, encodeDelta(written, await readFile(whole)), { mode: 0o600 });
  await rename(`${path}.next`, path);
  await readPreimage(directory, compacted, written);
  return compacted;
}

/**
 * Removes the copies a sealed manifest does not name. A pass that stopped, or could not remove a
 * whole copy it had replaced, leaves one; only the manifest says which copy an undo reads.
 */
async function removeUnnamedCopies(
  directory: string,
  entries: readonly BackupEntry[],
): Promise<void> {
  const named = new Set(
    entries.flatMap((entry) => (entry.kind === "file" ? [entry.stored, entry.delta] : [])),
  );
  for (const name of await readdir(directory))
    if (COPY_NAME.test(name) && !named.has(name)) await rm(resolve(directory, name));
}

/** Shrinks one backup's whole copies; false when it has none that can shrink. */
async function compactBackup(
  repositoryRoot: string,
  manifest: BackupManifest,
  findWritten: FindWritten,
): Promise<boolean> {
  const directory = resolve(backupsRoot(repositoryRoot), manifest.backupId);
  let shrunk = false;
  const entries = [...manifest.entries];
  for (const [index, entry] of entries.entries()) {
    if (entry.kind !== "file" || entry.stored === null) continue;
    const compacted = await compactedEntry(directory, entry, findWritten);
    if (compacted === null) continue;
    entries[index] = compacted;
    shrunk = true;
  }
  if (!shrunk) return false;
  // A restore that ran meanwhile has the last word on the manifest.
  if ((await readManifest(repositoryRoot, manifest.backupId)).state !== "sealed") return false;
  // The manifest names the differences before the whole copies go, so a restore misses neither.
  await writeManifest(directory, { ...manifest, schemaVersion: 2, entries });
  await removeUnnamedCopies(directory, entries);
  return true;
}

/** Whether a backup's folder is no longer there; any other answer counts as still in place. */
async function isGone(directory: string): Promise<boolean> {
  try {
    await lstat(directory);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** One pass over the sealed backups, which reads each manifest while it holds the lock. */
async function compactSealedBackups(repositoryRoot: string): Promise<UncompactedBackup[]> {
  const root = backupsRoot(repositoryRoot);
  const failures: UncompactedBackup[] = [];
  const sealed = await sealedBackups(repositoryRoot);
  const findWritten = writtenContent(root, sealed);
  let compacted = 0;
  for (const manifest of sealed) {
    const directory = resolve(root, manifest.backupId);
    try {
      await removeUnnamedCopies(directory, manifest.entries);
      if (compacted === MAXIMUM_COMPACTED_BACKUPS) continue;
      if (await compactBackup(repositoryRoot, manifest, findWritten)) compacted += 1;
    } catch (error) {
      // Another command may release a backup after this pass listed it. A release moves the whole
      // folder at once, so nothing is left to shrink or to report.
      if (await isGone(directory)) continue;
      failures.push({ backupId: manifest.backupId, code: errorCode(error) });
    }
  }
  return failures;
}

/**
 * Stores the whole copies of sealed backups as differences from what their effects wrote
 * (ADR-0916). A restore already requires that content to be in place, so every undo keeps working.
 * One pass runs at a time in a repository, so none writes over a manifest another has changed.
 * A `taken` backup may belong to a running effect, so it is left alone. A failure keeps every copy
 * the manifest names and is returned, never thrown, because the effect itself has succeeded.
 */
export async function compactEffectBackups(repositoryRoot: string): Promise<UncompactedBackup[]> {
  try {
    return await withHostProcessLock(
      {
        path: resolve(backupsRoot(repositoryRoot), "compaction.lock"),
        busy: () =>
          new CommandFailure("backup_compaction_busy", "Another pass is shrinking the backups."),
      },
      () => compactSealedBackups(repositoryRoot),
    );
  } catch (error) {
    return [{ backupId: null, code: errorCode(error) }];
  }
}
