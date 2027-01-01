import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copyPrepared } from "../../../../packages/prepared-folder/src/index.ts";

/** Makes what the folder holds; a test file that only copies the folder never runs it. */
export const makesPrepared = (directory) => writeFile(join(directory, "file"), "prepared");

/** What a test file finds in its own copy of the prepared folder. */
export async function readPrepared() {
  const parent = await mkdtemp(join(tmpdir(), "lervo-ci-proof-prepared-"));
  try {
    const copy = join(parent, "copy");
    await copyPrepared("ci-proof-fixture", copy, makesPrepared);
    return await readFile(join(copy, "file"), "utf8");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
