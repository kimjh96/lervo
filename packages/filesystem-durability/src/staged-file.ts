// The hidden file a replacement is written to before it takes its real name, and what becomes of
// one whose process ended in between.
import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

const STAGED_NAME = /^\..+\.([1-9]\d*)\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/u;

/** A new hidden name in `directory`, beside `path` by default, that says which process writes it. */
export function stagedPath(path: string, directory = dirname(path)): string {
  return resolve(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
}

function processEnded(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Removes the staged files in `directory` whose process has ended, and answers how many. The rename
 * that would have made one real can no longer happen, so nothing is lost. A file whose process
 * number is in use stays until a later call. It reads the whole directory: call it from upkeep, and
 * beside a write only where the directory holds a fixed few files.
 */
export async function removeAbandonedStagedFiles(directory: string): Promise<number> {
  let removed = 0;
  for (const name of await readdir(directory)) {
    const writer = STAGED_NAME.exec(name)?.[1];
    if (writer === undefined || !processEnded(Number(writer))) continue;
    await rm(resolve(directory, name), { force: true });
    removed += 1;
  }
  return removed;
}
