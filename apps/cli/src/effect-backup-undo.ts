import { relative, resolve } from "node:path";

import { undoPlannedWrites } from "@lervo/repository-knowledge";

import type { EffectBackup } from "./effect-backup.js";
import {
  backupsRoot,
  readManifest,
  readPreimage,
  writeManifest,
} from "./effect-backup-manifest.js";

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
