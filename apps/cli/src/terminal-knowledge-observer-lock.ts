// The checkout's one knowledge observer slot: a lock file beside the session state that names its
// holder process, so two observers never settle the same deliveries, and a dead holder's slot is
// taken over.
import { constants } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { knowledgeDeliveryStateDirectory } from "./terminal-knowledge-session.js";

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
 * run settles the same deliveries. A slot whose holder process is gone is taken over.
 */
export async function acquireKnowledgeObserver(
  root: string,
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
      await handle.writeFile(`${JSON.stringify({ processId: process.pid })}\n`);
      await handle.close();
      return () => rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = await readFile(path, "utf8")
        .then((text) => (JSON.parse(text) as { processId?: unknown }).processId)
        .catch(() => undefined);
      if (typeof holder !== "number" || processIsAlive(holder)) return null;
      await rm(path, { force: true });
    }
  }
  return null;
}
