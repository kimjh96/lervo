// The checkout's one knowledge observer slot: a lock file beside the session state that names its
// holder process, so two observers never settle the same deliveries, and a dead holder's slot is
// taken over.
import { constants } from "node:fs";
import { lstat, open, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { knowledgeDeliveryStateDirectory } from "./terminal-knowledge-session.js";

/**
 * How long a lock that names no holder is left to the observer that created it and is still
 * writing its process ID. Past it, the lock is one a process left when it stopped between creating
 * the file and writing to it, and the slot is taken over (pli_7619f36d).
 */
export const UNNAMED_OBSERVER_LOCK_GRACE_MS = 60_000;

function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The checkout's one observer slot: a release function, or null while another observer runs, whose
 * run settles the same deliveries. A slot whose holder process is gone is taken over, and so is one
 * whose lock has named no holder for `UNNAMED_OBSERVER_LOCK_GRACE_MS`.
 */
export async function acquireKnowledgeObserver(
  root: string,
  now: Date,
): Promise<(() => Promise<void>) | null> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const path = resolve(directory, "observer.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        await handle.writeFile(`${JSON.stringify({ processId: process.pid })}\n`);
      } catch (error) {
        // A lock this observer could not name itself in is removed, never left to block the slot.
        await handle.close();
        await rm(path, { force: true });
        throw error;
      }
      await handle.close();
      return () => rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = await readFile(path, "utf8")
        .then((text) => (JSON.parse(text) as { processId?: unknown }).processId)
        .catch(() => undefined);
      if (
        typeof holder === "number" ? processIsAlive(holder) : !(await unnamedPastGrace(path, now))
      )
        return null;
      await rm(path, { force: true });
    }
  }
  return null;
}

/** Whether a lock that names no holder was last written at least the grace period before `now`. */
async function unnamedPastGrace(path: string, now: Date): Promise<boolean> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    // A lock removed meanwhile leaves the slot free for the next attempt.
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return stats === null || now.getTime() - stats.mtimeMs >= UNNAMED_OBSERVER_LOCK_GRACE_MS;
}
