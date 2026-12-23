import { readFile, rename, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import { CommandFailure } from "./command-error-output.js";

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
  /** The stored preimage file name, or null when the path did not exist. */
  stored: string | null;
  beforeHash: string | null;
  /** The preimage's permission bits, restored with its bytes. */
  mode?: number;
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
  schemaVersion: 1;
  backupId: string;
  effect: EffectBackupKind;
  reason: string;
  createdAt: string;
  state: "taken" | "sealed" | "restored";
  entries: BackupEntry[];
  /** At most 256; present only for a layout effect that moved documents. */
  layoutMoves?: BackedUpLayoutMove[];
  /** How many derived-state entries this backup gave up, because no restore could use them (ADR-0916). */
  releasedDerivedPaths?: number;
}

const BACKUP_ID = /^lbk_[a-f0-9]{24}$/u;

export function backupsRoot(repositoryRoot: string): string {
  return resolve(resolveProjectPaths(repositoryRoot).data, "backups");
}

export function isBackupId(name: string): boolean {
  return BACKUP_ID.test(name);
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
    if (manifest.schemaVersion !== 1 || manifest.backupId !== backupId) throw new Error();
    return manifest;
  } catch {
    throw new CommandFailure("backup_missing", `Backup ${backupId} does not exist here.`);
  }
}
