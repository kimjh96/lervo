// Copies of the room's old file (ADR-0700, "Moving old records"), made when a core starts and before
// anything can write that file again: the old router drops what is damaged at its next write and what
// is a day old, also what has not moved yet. Only the copies are moved from, and none is deleted.
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { EMPTY_OLD_ROOM, mergeOldRooms, type OldRoom, readOldRoom } from "./old-room.js";

const COPY = /^[a-f0-9]{24}\.json$/u;

export function oldRoomCopiesPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "old-room");
}

/**
 * Copies the file as it is now, unless a copy of the same bytes is there; true when one is, or when
 * there is no file. It is synchronous, so nothing this process does comes before it.
 */
export function copyOldRoom(path: string, directory: string): boolean {
  let temporary: string | null = null;
  try {
    const bytes = readFileSync(path);
    const name = `${sha256(bytes).slice("sha256:".length, "sha256:".length + 24)}.json`;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (readdirSync(directory).includes(name)) return true;
    temporary = resolve(directory, `${name}.${process.pid}.tmp`);
    writeFileSync(temporary, bytes, { mode: 0o600, flush: true });
    chmodSync(temporary, 0o600);
    renameSync(temporary, resolve(directory, name));
    return true;
  } catch (error) {
    if (temporary === null && (error as NodeJS.ErrnoException).code === "ENOENT") return true;
    if (temporary !== null) rmSync(temporary, { force: true });
    return false;
  }
}

/** What all copies hold together, and whether one of them could not be read. */
export async function readOldRoomCopies(
  directory: string,
): Promise<{ readonly room: OldRoom; readonly unreadable: boolean }> {
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => COPY.test(name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    names = [];
  }
  let room = EMPTY_OLD_ROOM;
  let unreadable = false;
  for (const name of names)
    try {
      room = mergeOldRooms(room, await readOldRoom(resolve(directory, name)));
    } catch {
      unreadable = true;
    }
  return { room, unreadable };
}
