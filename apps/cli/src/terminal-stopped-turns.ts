// Which turns a first `Stop` came for (pli_d3935de6). A `Stop` that was cut off before its records
// leaves its turn's marker behind (terminal-open-turns.ts), and the next prompt must still start a
// turn of its own. Each turn has a file of its own, named by its prompt's context event, so a mark
// that is written beside or after the next prompt can never change another turn's marker.
import { constants } from "node:fs";
import { lstat, open, opendir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";

/** A mark leaves with its turn's marker; one written after that goes at a `Stop` this much later. */
const STOPPED_TURN_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Says that a first `Stop` came for the turn of `contextEventId`. */
export async function recordStoppedTurn(root: string, contextEventId: string): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(root, "stopped-turns", true);
    await removeOldMarks(directory);
    const handle = await open(
      resolve(directory, contextEventId),
      constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.close();
  } catch {
    // Without the mark, a marker this Stop leaves behind lends its start to the next prompt's turn.
  }
}

/** Whether a first `Stop` came for the turn of `contextEventId`. */
export async function turnHasStopped(root: string, contextEventId: string): Promise<boolean> {
  try {
    const directory = await terminalIntegrationDirectory(root, "stopped-turns", false);
    return (await lstat(resolve(directory, contextEventId))).isFile();
  } catch {
    return false;
  }
}

/** Removes the mark of a turn whose marker goes. */
export async function forgetStoppedTurn(root: string, contextEventId: string): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(root, "stopped-turns", false);
    await rm(resolve(directory, contextEventId), { force: true });
  } catch {
    // A mark that stays names a turn that is over, and goes after its retention.
  }
}

async function removeOldMarks(directory: string): Promise<void> {
  const before = Date.now() - STOPPED_TURN_RETENTION_MS;
  for await (const entry of await opendir(directory)) {
    const path = resolve(directory, entry.name);
    if (entry.isFile() && (await lstat(path)).mtimeMs < before) await rm(path, { force: true });
  }
}
