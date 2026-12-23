import { randomUUID } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

/** Repository-relative root of the bounded pre-activation backups: one directory per target. */
export const EVENT_WRITER_BACKUP_DIRECTORY = ".lervo/data/event-writer-backups";

export interface EventWriterActivationBackup {
  /** Repository-relative directory holding the latest backup for this target version. */
  path: string;
  coordinate: "copied" | "absent";
}

async function exists(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw Object.assign(new Error("An event writer backup source is not a regular file."), {
        code: "event_writer_backup_failed",
      });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * ADR-0470: keeps the previous writer coordinate before an automatic activation, which is all a
 * writer rollback restores. The event database is not copied (ADR-0651, amended 2026-12-23): an
 * activation never changes it, and putting an earlier copy back would lose every later event.
 * Each target version keeps only its latest backup.
 */
export async function createEventWriterActivationBackup(input: {
  repositoryRoot: string;
  targetEventSchemaVersion: number;
  planId: string;
  now: Date;
}): Promise<EventWriterActivationBackup> {
  const paths = resolveProjectPaths(input.repositoryRoot);
  const relative = `${EVENT_WRITER_BACKUP_DIRECTORY}/schema-${input.targetEventSchemaVersion}`;
  const parent = resolve(input.repositoryRoot, EVENT_WRITER_BACKUP_DIRECTORY);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const preparing = resolve(parent, `.preparing-${randomUUID()}`);
  await mkdir(preparing, { mode: 0o700 });
  try {
    const coordinate = (await exists(paths.eventContract)) ? "copied" : "absent";
    if (coordinate === "copied") {
      await copyFile(paths.eventContract, resolve(preparing, "event-contract.json"));
      await chmod(resolve(preparing, "event-contract.json"), 0o600);
    }
    await writeFile(
      resolve(preparing, "backup.json"),
      `${JSON.stringify(
        {
          schemaVersion: 2,
          kind: "event_writer_activation_backup",
          createdAt: input.now.toISOString(),
          planId: input.planId,
          targetEventSchemaVersion: input.targetEventSchemaVersion,
          coordinate,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600, flag: "wx" },
    );
    const destination = resolve(input.repositoryRoot, relative);
    await rm(destination, { recursive: true, force: true });
    await rename(preparing, destination);
    return { path: relative, coordinate };
  } catch (error) {
    await rm(preparing, { recursive: true, force: true });
    throw Object.assign(
      new Error("The previous writer coordinate could not be kept before activation.", {
        cause: error,
      }),
      { code: "event_writer_backup_failed" },
    );
  }
}
