import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { beginsWithHeaderLine } from "./structural-publication-ownership.js";

/** Whether the file at `path` begins with the line `header`. Only that line's bytes are read. */
export async function fileBeginsWithHeader(path: string, header: string): Promise<boolean> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const first = Buffer.alloc(Buffer.byteLength(`${header}\n`));
    const { bytesRead } = await handle.read(first, 0, first.byteLength, 0);
    return beginsWithHeaderLine(first.subarray(0, bytesRead), header);
  } finally {
    await handle.close();
  }
}
