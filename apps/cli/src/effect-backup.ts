import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { capabilityRoot } from "@lervo/capabilities";
import type { PlannedWrites } from "@lervo/repository-knowledge";
import { shellWord } from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import {
  backupsRoot,
  bytesHash,
  readManifest,
  readPreimage,
  within,
  writeManifest,
  type BackedUpLayoutMove,
  type BackupEntry,
  type BackupManifest,
  type EffectBackupKind,
  type FileEntry,
} from "./effect-backup-manifest.js";
import { pruneBackups } from "./effect-backup-retention.js";
import { assertHoldsNoSave } from "./held-saves.js";

export type { BackedUpLayoutMove } from "./effect-backup-manifest.js";
export { compactEffectBackups, type UncompactedBackup } from "./effect-backup-compaction.js";
export {
  deleteReleasedBackups,
  effectBackupKeptUntil,
  releaseEffectBackup,
  type UndeletedBackup,
} from "./effect-backup-retention.js";

export interface EffectBackup {
  backupId: string;
  effect: EffectBackupKind;
}

export interface EffectBackupRestore {
  backupId: string;
  effect: EffectBackupKind;
  restoredPaths: number;
  /** The layout moves the restore undid; empty for any other effect. */
  layoutMoves: BackedUpLayoutMove[];
}

const MAXIMUM_DIRECTORY_FILES = 4_096;

async function fileHash(path: string): Promise<string | null> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile())
      throw new CommandFailure("backup_unsafe", "A backed-up path is not a file.");
    return bytesHash(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A content digest of a directory tree; symbolic links and special files are refused. */
async function directoryDigest(path: string): Promise<string | null> {
  const files: string[] = [];
  const visit = async (current: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const child = resolve(current, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile())
        files.push(
          `${relative(path, child).split(sep).join("/")}\0${bytesHash(await readFile(child))}`,
        );
      else throw new CommandFailure("backup_unsafe", "A backed-up directory holds a special file.");
      if (files.length > MAXIMUM_DIRECTORY_FILES)
        throw new CommandFailure("backup_unsafe", "A backed-up directory exceeds its file bound.");
    }
  };
  try {
    await visit(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return bytesHash(Buffer.from(files.join("\n")));
}

/** A restore writes only inside the repository or the user's capability root. */
function assertRestorable(repositoryRoot: string, path: string): void {
  if (!within(repositoryRoot, path) && !within(capabilityRoot(repositoryRoot, "user"), path))
    throw new CommandFailure("backup_invalid", "A backup names a path outside its repository.");
}

/**
 * Takes the backup before an effect: the bytes of each file (or its absence), each directory the
 * effect will create, and each directory the effect removes, which is moved into the backup. An
 * effect that knows what it leaves at its files says so in `writes`, by absolute path.
 */
export async function takeEffectBackup(input: {
  repositoryRoot: string;
  effect: EffectBackupKind;
  reason: string;
  files?: readonly string[];
  writes?: PlannedWrites;
  createdDirectories?: readonly string[];
  movedDirectories?: readonly string[];
  layoutMoves?: readonly BackedUpLayoutMove[];
  now?: Date;
}): Promise<EffectBackup> {
  const backupId = `lbk_${randomBytes(12).toString("hex")}`;
  const directory = resolve(backupsRoot(input.repositoryRoot), backupId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const entries: BackupEntry[] = [];
  for (const [index, path] of (input.files ?? []).entries()) {
    const beforeHash = await fileHash(path);
    const written = input.writes?.get(path);
    const planned = written === undefined ? {} : { afterHash: written };
    const stored = beforeHash === null ? null : `file-${index}`;
    if (stored === null) {
      entries.push({ kind: "file", path, stored, beforeHash, ...planned });
      continue;
    }
    await writeFile(resolve(directory, stored), await readFile(path), { mode: 0o600 });
    entries.push({
      kind: "file",
      path,
      stored,
      beforeHash,
      mode: (await lstat(path)).mode & 0o777,
      ...planned,
    });
  }
  for (const path of input.createdDirectories ?? [])
    entries.push({ kind: "created_directory", path });
  for (const [index, path] of (input.movedDirectories ?? []).entries()) {
    const stored = `tree-${index}`;
    await rename(path, resolve(directory, stored));
    entries.push({ kind: "moved_directory", path, stored });
  }
  await writeManifest(directory, {
    schemaVersion: 1,
    backupId,
    effect: input.effect,
    reason: input.reason.slice(0, 400),
    createdAt: (input.now ?? new Date()).toISOString(),
    state: "taken",
    entries,
    ...(input.layoutMoves === undefined || input.layoutMoves.length === 0
      ? {}
      : {
          layoutMoves: input.layoutMoves
            .slice(0, 256)
            .map(({ fromPath, toPath, contentHash }) => ({ fromPath, toPath, contentHash })),
        }),
  });
  await pruneBackups(input.repositoryRoot, input.now ?? new Date());
  return { backupId, effect: input.effect };
}

/**
 * Records what the effect wrote, so a restore refuses to undo a later edit. A file whose content
 * the effect named beforehand keeps that: the disk may already hold a save made since.
 */
export async function sealEffectBackup(
  repositoryRoot: string,
  backup: EffectBackup,
): Promise<void> {
  const manifest = await readManifest(repositoryRoot, backup.backupId);
  const entries: BackupEntry[] = [];
  for (const entry of manifest.entries)
    entries.push(
      entry.kind === "file"
        ? entry.afterHash === undefined
          ? { ...entry, afterHash: await fileHash(entry.path) }
          : entry
        : entry.kind === "created_directory"
          ? { ...entry, afterDigest: await directoryDigest(entry.path) }
          : entry,
    );
  await writeManifest(resolve(backupsRoot(repositoryRoot), backup.backupId), {
    ...manifest,
    state: "sealed",
    entries,
  });
}

/**
 * Whether a file holds something its effect did not leave there. An effect cut off before its seal
 * may not have reached the file, or may have put it back, so the content from before it is no
 * change either. Nor is an absent file: an undo takes the written file out before it puts the old
 * one in, and restoring over nothing loses no save.
 */
async function fileChanged(entry: FileEntry, state: BackupManifest["state"]): Promise<boolean> {
  if (entry.afterHash === undefined) return false;
  const now = await fileHash(entry.path);
  if (now === entry.afterHash) return false;
  return state !== "taken" || (now !== null && now !== entry.beforeHash);
}

/** Reads and checks every file's copy, so a damaged one is found before the first write. */
async function readPreimages(
  directory: string,
  manifest: BackupManifest,
): Promise<Map<BackupEntry, Buffer | null>> {
  const preimages = new Map<BackupEntry, Buffer | null>();
  for (const entry of manifest.entries)
    if (entry.kind === "file")
      preimages.set(
        entry,
        await readPreimage(
          directory,
          entry,
          entry.delta === undefined || entry.afterHash === null
            ? new Uint8Array()
            : await readFile(entry.path),
        ),
      );
  return preimages;
}

/**
 * Restores a backup. Every file and created directory must still hold what the effect wrote, or
 * the restore fails with `restore_conflict` and changes nothing. A damaged copy fails it with
 * `backup_damaged`, before the first write. A moved derived-state tree
 * replaces the current derived state, which is rebuildable unless it holds a person's save: then the
 * restore fails with `person_save_held` and changes nothing.
 */
export async function restoreEffectBackup(input: {
  repositoryRoot: string;
  backupId: string;
}): Promise<EffectBackupRestore> {
  const manifest = await readManifest(input.repositoryRoot, input.backupId);
  if (manifest.state === "restored")
    throw new CommandFailure("restore_conflict", `Backup ${input.backupId} was already restored.`);
  const directory = resolve(backupsRoot(input.repositoryRoot), input.backupId);
  for (const entry of manifest.entries) {
    assertRestorable(input.repositoryRoot, entry.path);
    if (entry.kind === "moved_directory") await assertHoldsNoSave(input.repositoryRoot, entry.path);
    const changed =
      entry.kind === "file"
        ? await fileChanged(entry, manifest.state)
        : entry.kind === "created_directory"
          ? entry.afterDigest !== undefined &&
            (await directoryDigest(entry.path)) !== entry.afterDigest
          : false;
    if (changed)
      throw new CommandFailure(
        "restore_conflict",
        `A path in backup ${input.backupId} changed after Lervo wrote it, so nothing was restored.`,
      );
  }
  let preimages: Map<BackupEntry, Buffer | null>;
  try {
    preimages = await readPreimages(directory, manifest);
  } catch (error) {
    // A pass that shrank this backup meanwhile moved its copies: read what the manifest names now.
    const current = await readManifest(input.repositoryRoot, input.backupId);
    if (isDeepStrictEqual(current, manifest)) throw error;
    return restoreEffectBackup(input);
  }
  for (const entry of manifest.entries) {
    if (entry.kind === "file") {
      const preimage = preimages.get(entry) ?? null;
      if (preimage === null) await rm(entry.path, { force: true });
      else {
        await mkdir(dirname(entry.path), { recursive: true });
        const next = `${entry.path}.lervo-restore`;
        await writeFile(next, preimage);
        await chmod(next, entry.mode ?? 0o644);
        await rename(next, entry.path);
      }
    } else if (entry.kind === "created_directory") {
      await rm(entry.path, { recursive: true, force: true });
    } else {
      const replaced = `${entry.path}.lervo-restore-${input.backupId}`;
      await rename(entry.path, replaced).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      await rename(resolve(directory, entry.stored), entry.path);
      await rm(replaced, { recursive: true, force: true });
    }
  }
  await writeManifest(directory, { ...manifest, state: "restored" });
  return {
    backupId: input.backupId,
    effect: manifest.effect,
    restoredPaths: manifest.entries.length,
    layoutMoves: manifest.layoutMoves ?? [],
  };
}

/** The one command that undoes a backed-up effect, from whichever folder it is run. */
export function effectBackupUndoCommand(backupId: string, repositoryRoot: string): string {
  return `lervo state restore ${backupId} --root ${shellWord(repositoryRoot)}`;
}
