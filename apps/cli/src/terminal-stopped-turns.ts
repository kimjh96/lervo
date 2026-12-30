// Which turns a first `Stop` came for (pli_d3935de6). A `Stop` that was cut off before its records
// leaves its turn's marker behind (terminal-open-turns.ts), and the next prompt must still start a
// turn of its own. Each turn has a file of its own, named by its prompt's context event, so a mark
// that is written beside or after the next prompt never writes another turn's marker.
import { constants } from "node:fs";
import { lstat, open, opendir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";

const STOPPED_TURNS = "stopped-turns";
/** A mark leaves with its turn's marker; one written after that goes at a `Stop` this much later. */
const STOPPED_TURN_RETENTION_MS = 24 * 60 * 60 * 1000;

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Says that a first `Stop` came for the turn of `contextEventId`; throws when it cannot. */
export async function recordStoppedTurn(root: string, contextEventId: string): Promise<void> {
  const directory = await terminalIntegrationDirectory(root, STOPPED_TURNS, true);
  const handle = await open(
    resolve(directory, contextEventId),
    constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  await handle.close();
  await removeOldMarks(directory);
}

/** Whether a first `Stop` came for the turn of `contextEventId`; throws when that cannot be read. */
export async function turnHasStopped(root: string, contextEventId: string): Promise<boolean> {
  try {
    const directory = await terminalIntegrationDirectory(root, STOPPED_TURNS, false);
    return (await lstat(resolve(directory, contextEventId))).isFile();
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

/** Removes the mark of a turn whose marker goes. */
export async function forgetStoppedTurn(root: string, contextEventId: string): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(root, STOPPED_TURNS, false);
    await rm(resolve(directory, contextEventId), { force: true });
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

/** Removes the marks past their retention. Another `Stop` may remove the same ones beside it. */
export async function removeOldMarks(directory: string): Promise<void> {
  const before = Date.now() - STOPPED_TURN_RETENTION_MS;
  for await (const entry of await opendir(directory)) {
    if (!entry.isFile()) continue;
    const path = resolve(directory, entry.name);
    const mark = await lstat(path).catch((error: unknown) => {
      if (absent(error)) return null;
      throw error;
    });
    if (mark !== null && mark.mtimeMs < before) await rm(path, { force: true });
  }
}
