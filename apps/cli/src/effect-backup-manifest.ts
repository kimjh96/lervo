import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import { CommandFailure } from "./command-error-output.js";
import { applyDelta } from "./effect-backup-delta.js";

/**
 * ADR-0561 step two for effects Git does not hold: provider hook files, a derived-state reset,
 * capability packages, skill authorization manifests, and since ADR-0708 every command-run effect
 * Lervo leaves in the working tree instead of committing (`working_tree_effect`). A backup is
 * taken before the write, sealed with the written result, and restored by
 * `lervo state restore <backup-id>`.
 */
export type EffectBackupKind =
  | "terminal_integration"
  | "working_tree_effect"
  | "state_reset"
  | "capability_install"
  | "capability_migration"
  | "skill_authorization";

export interface FileEntry {
  kind: "file";
  path: string;
  /** The whole preimage's file name, or null when `delta` holds it or the path did not exist. */
  stored: string | null;
  /** The preimage's file name as a difference from the content `afterHash` names (ADR-0916). */
  delta?: string;
  /** Null when the path did not exist before the effect. */
  beforeHash: string | null;
  /** The preimage's permission bits, restored with its bytes. */
  mode?: number;
  /** What the effect leaves here: planned when the backup is taken, or read when it is sealed. */
  afterHash?: string | null;
}

interface CreatedDirectoryEntry {
  kind: "created_directory";
  path: string;
  afterDigest?: string | null;
}

interface MovedDirectoryEntry {
  kind: "moved_directory";
  path: string;
  stored: string;
}

export type BackupEntry = FileEntry | CreatedDirectoryEntry | MovedDirectoryEntry;

/**
 * A document move a working-tree layout effect made. A restore records it as reverted, so no
 * later layout plan moves the same bytes again (ADR-0561, ADR-0708).
 */
export interface BackedUpLayoutMove {
  fromPath: string;
  toPath: string;
  contentHash: string;
}

export interface BackupManifest {
  /** 2 once an entry has a `delta`, so a CLI that cannot read one refuses the whole backup. */
  schemaVersion: 1 | 2;
  backupId: string;
  effect: EffectBackupKind;
  reason: string;
  createdAt: string;
  state: "taken" | "sealed" | "restored";
  entries: BackupEntry[];
  /** At most 256; present only for a layout effect that moved documents. */
  layoutMoves?: BackedUpLayoutMove[];
}

const BACKUP_ID = /^lbk_[a-f0-9]{24}$/u;

export function backupsRoot(repositoryRoot: string): string {
  return resolve(resolveProjectPaths(repositoryRoot).data, "backups");
}

export function isBackupId(name: string): boolean {
  return BACKUP_ID.test(name);
}

export function bytesHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * A backed-up file's bytes from before the effect, or null when the path did not exist. `written`
 * is the content the effect left, which a stored difference is applied to. Bytes that do not match
 * the recorded hash are refused, so a damaged copy is never put back.
 */
export async function readPreimage(
  directory: string,
  entry: FileEntry,
  written: Uint8Array,
): Promise<Buffer | null> {
  if (entry.beforeHash === null) return null;
  let bytes: Buffer | null = null;
  let cause: unknown;
  try {
    if (entry.delta !== undefined)
      bytes = applyDelta(written, await readFile(resolve(directory, entry.delta)));
    else if (entry.stored !== null) bytes = await readFile(resolve(directory, entry.stored));
  } catch (error) {
    cause = error;
  }
  if (bytes === null || bytesHash(bytes) !== entry.beforeHash)
    throw new CommandFailure(
      "backup_damaged",
      `The stored copy of ${entry.path} is missing or damaged, so nothing was restored.`,
      {},
      { cause },
    );
  return bytes;
}

export function within(root: string, path: string): boolean {
  const relation = relative(root, path);
  return relation !== "" && !relation.startsWith("..") && !relation.startsWith(sep);
}

export async function writeManifest(directory: string, manifest: BackupManifest): Promise<void> {
  const path = resolve(directory, "manifest.json");
  await writeFile(`${path}.next`, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.next`, path);
}

export async function readManifest(
  repositoryRoot: string,
  backupId: string,
): Promise<BackupManifest> {
  if (!BACKUP_ID.test(backupId))
    throw new CommandFailure("backup_invalid", "Name a backup by its lbk_ identifier.");
  try {
    const manifest = JSON.parse(
      await readFile(resolve(backupsRoot(repositoryRoot), backupId, "manifest.json"), "utf8"),
    ) as BackupManifest;
    if (![1, 2].includes(manifest.schemaVersion) || manifest.backupId !== backupId)
      throw new Error();
    return manifest;
  } catch {
    throw new CommandFailure("backup_missing", `Backup ${backupId} does not exist here.`);
  }
}
