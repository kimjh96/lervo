import { closeSync, constants, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";

import { beginsWithHeaderLine } from "./structural-publication-ownership.js";

const READ_WITHOUT_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** Whether the file at `path` begins with the line `header`. Only that line's bytes are read. */
export async function fileBeginsWithHeader(path: string, header: string): Promise<boolean> {
  const handle = await open(path, READ_WITHOUT_LINK);
  try {
    const first = Buffer.alloc(Buffer.byteLength(`${header}\n`));
    const { bytesRead } = await handle.read(first, 0, first.byteLength, 0);
    return beginsWithHeaderLine(first.subarray(0, bytesRead), header);
  } finally {
    await handle.close();
  }
}

/** Opens nothing that a link names, and waits for no writer of a pipe. */
export const LOOK = READ_WITHOUT_LINK | constants.O_NONBLOCK;

/** Whether the regular file at `path` can be read. Nothing of it is. */
export function opensForReading(path: string): boolean {
  try {
    closeSync(openSync(path, LOOK));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether each path is surely free or a file that begins with the line `header`. False where a
 * place cannot be read as a file. An inspection asks it of every generated page, and a few bytes
 * of a file cost less than handing the reading to another thread.
 */
export function pathsFreeOrGenerated(paths: readonly string[], header: string): boolean {
  const first = Buffer.alloc(Buffer.byteLength(`${header}\n`));
  return paths.every((path) => {
    let file: number;
    try {
      file = openSync(path, LOOK);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    try {
      const bytesRead = readSync(file, first, 0, first.byteLength, null);
      return beginsWithHeaderLine(first.subarray(0, bytesRead), header);
    } catch {
      return false;
    } finally {
      closeSync(file);
    }
  });
}
