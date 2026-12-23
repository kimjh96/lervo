import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

import { capabilityRoot } from "@lervo/capabilities";

import { CommandFailure } from "./command-error-output.js";
import {
  backupsRoot,
  readManifest,
  within,
  writeManifest,
  type BackedUpLayoutMove,
  type BackupEntry,
  type EffectBackupKind,
} from "./effect-backup-manifest.js";
import { pruneBackups, releaseSupersededDerivedState } from "./effect-backup-retention.js";

export type { BackedUpLayoutMove } from "./effect-backup-manifest.js";
export { effectBackupKeptUntil } from "./effect-backup-retention.js";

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
  /** Derived-state paths left as they are, because Lervo has rewritten them since (ADR-0916). */
  releasedDerivedPaths: number;
}

const MAXIMUM_DIRECTORY_FILES = 4_096;

function hash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function fileHash(path: string): Promise<string | null> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile())
      throw new CommandFailure("backup_unsafe", "A backed-up path is not a file.");
    return hash(await readFile(path));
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
        files.push(`${relative(path, child).split(sep).join("/")}\0${hash(await readFile(child))}`);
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
  return hash(Buffer.from(files.join("\n")));
}

/** A restore writes only inside the repository or the user's capability root. */
function assertRestorable(repositoryRoot: string, path: string): void {
  if (!within(repositoryRoot, path) && !within(capabilityRoot(repositoryRoot, "user"), path))
    throw new CommandFailure("backup_invalid", "A backup names a path outside its repository.");
}

/**
 * Takes the backup before an effect: the bytes of each file (or its absence), each directory the
 * effect will create, and each directory the effect removes, which is moved into the backup.
 */
export async function takeEffectBackup(input: {
  repositoryRoot: string;
  effect: EffectBackupKind;
  reason: string;
  files?: readonly string[];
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
    const stored = beforeHash === null ? null : `file-${index}`;
    if (stored === null) {
      entries.push({ kind: "file", path, stored, beforeHash });
      continue;
    }
    await writeFile(resolve(directory, stored), await readFile(path), { mode: 0o600 });
    entries.push({
      kind: "file",
      path,
      stored,
      beforeHash,
      mode: (await lstat(path)).mode & 0o777,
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

/** Records what the effect wrote, so a restore refuses to undo a later edit. */
export async function sealEffectBackup(
  repositoryRoot: string,
  backup: EffectBackup,
): Promise<void> {
  const manifest = await readManifest(repositoryRoot, backup.backupId);
  const entries: BackupEntry[] = [];
  for (const entry of manifest.entries)
    entries.push(
      entry.kind === "file"
        ? { ...entry, afterHash: await fileHash(entry.path) }
        : entry.kind === "created_directory"
          ? { ...entry, afterDigest: await directoryDigest(entry.path) }
          : entry,
    );
  await writeManifest(resolve(backupsRoot(repositoryRoot), backup.backupId), {
    ...manifest,
    state: "sealed",
    entries,
  });
  await releaseSupersededDerivedState(repositoryRoot);
}

/**
 * Restores a backup. Every file and created directory must still hold what the effect wrote, or
 * the restore fails with `restore_conflict` and changes nothing. A moved derived-state tree
 * replaces the current derived state, which is rebuildable.
 */
export async function restoreEffectBackup(input: {
  repositoryRoot: string;
  backupId: string;
}): Promise<EffectBackupRestore> {
  const manifest = await readManifest(input.repositoryRoot, input.backupId);
  if (manifest.state === "restored")
    throw new CommandFailure("restore_conflict", `Backup ${input.backupId} was already restored.`);
  if (manifest.entries.length === 0 && (manifest.releasedDerivedPaths ?? 0) > 0)
    throw new CommandFailure(
      "restore_conflict",
      `Lervo has rewritten the derived state in backup ${input.backupId} since, so nothing was restored.`,
    );
  const directory = resolve(backupsRoot(input.repositoryRoot), input.backupId);
  for (const entry of manifest.entries) {
    assertRestorable(input.repositoryRoot, entry.path);
    const changed =
      entry.kind === "file"
        ? entry.afterHash !== undefined && (await fileHash(entry.path)) !== entry.afterHash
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
  for (const entry of manifest.entries) {
    if (entry.kind === "file") {
      if (entry.stored === null) await rm(entry.path, { force: true });
      else {
        await mkdir(dirname(entry.path), { recursive: true });
        const next = `${entry.path}.lervo-restore`;
        await writeFile(next, await readFile(resolve(directory, entry.stored)));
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
    releasedDerivedPaths: manifest.releasedDerivedPaths ?? 0,
  };
}

/** The one command that undoes a backed-up effect. */
export function effectBackupUndoCommand(backupId: string): string {
  return `lervo state restore ${backupId}`;
}
