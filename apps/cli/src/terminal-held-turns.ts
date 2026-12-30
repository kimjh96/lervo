// When a turn that its first `Stop` held had opened (pli_eaab4a96). That `Stop` records the turn and
// removes its marker (terminal-open-turns.ts), but the agent goes on, and a background task's
// notification may come before the turn ends. The prompt that brings it takes the time from here,
// so what the turn did before it still counts. One fixed file per session, replaced by each hold.
import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

import {
  terminalIntegrationDirectory,
  terminalSessionFileName,
} from "./terminal-integration-directory.js";
import { OPEN_TERMINAL_TURN_EXPIRY_MS } from "./terminal-open-turns.js";
import { removeOldMarks } from "./terminal-stopped-turns.js";

const HELD_TURNS = "held-turns";
/** An ISO time and its line end; a longer file is not one of these. */
const MAXIMUM_BYTES = 64;

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Says that the session's turn, open since `openedAt`, was held; throws when it cannot. */
async function recordHeldTurn(
  root: string,
  providerSessionDigest: string,
  openedAt: string,
): Promise<void> {
  const directory = await terminalIntegrationDirectory(root, HELD_TURNS, true);
  const temporary = resolve(directory, `.${randomUUID()}.tmp`);
  try {
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(`${openedAt}\n`);
    } finally {
      await handle.close();
    }
    await rename(temporary, resolve(directory, terminalSessionFileName(providerSessionDigest)));
  } finally {
    await rm(temporary, { force: true });
  }
  await removeOldMarks(directory);
}

/**
 * What a `Stop` leaves of its turn: held, it has been open since `openedAt`; null when it ended or
 * its start is not known, so that no later prompt counts as inside it.
 */
export async function keepHeldTurn(
  root: string,
  providerSessionDigest: string,
  openedAt: string | null,
): Promise<void> {
  if (openedAt === null) await forgetHeldTurn(root, providerSessionDigest);
  else await recordHeldTurn(root, providerSessionDigest, openedAt);
}

/** Removes what is held of the session. Throws when the file cannot be removed. */
async function forgetHeldTurn(root: string, providerSessionDigest: string): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(root, HELD_TURNS, false);
    await rm(resolve(directory, terminalSessionFileName(providerSessionDigest)), { force: true });
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

/**
 * When the held turn that a prompt at `now` comes inside of had opened, or null when none is held;
 * the prompt's marker carries it from here on, so the file goes. A turn past the markers' expiry
 * is not given. Throws when what is held cannot be read.
 */
export async function takeHeldTurn(
  root: string,
  providerSessionDigest: string,
  now: Date,
): Promise<string | null> {
  let openedAt: string;
  try {
    const directory = await terminalIntegrationDirectory(root, HELD_TURNS, false);
    const handle = await open(
      resolve(directory, terminalSessionFileName(providerSessionDigest)),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(MAXIMUM_BYTES));
      openedAt = buffer.subarray(0, bytesRead).toString("utf8").trim();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
  await forgetHeldTurn(root, providerSessionDigest);
  const age = now.getTime() - Date.parse(openedAt);
  if (Number.isNaN(age)) throw new Error("held_turn_malformed");
  return age >= 0 && age <= OPEN_TERMINAL_TURN_EXPIRY_MS ? openedAt : null;
}
