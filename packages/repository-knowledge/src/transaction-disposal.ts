import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

const PREPARING_PREFIX = ".materialization-preparing-";
const FINISHED_PREFIX = ".materialization-finished-";

/** Makes the folder a write is prepared in, before it becomes the transaction. */
export function createPreparingFolder(parent: string): Promise<string> {
  return mkdtemp(resolve(parent, PREPARING_PREFIX));
}

/**
 * Removes what a write killed while preparing, or a clean-up that was cut off, left. The caller
 * holds the source gate, so no live write owns any of these folders. One that does not go is tried
 * again next time.
 */
async function removeEarlierLeftovers(parent: string, own: string): Promise<void> {
  const names = await readdir(parent);
  await Promise.allSettled(
    names
      .filter((name) => name.startsWith(PREPARING_PREFIX) || name.startsWith(FINISHED_PREFIX))
      .filter((name) => name !== basename(own))
      .map((name) => rm(resolve(parent, name), { recursive: true })),
  );
}

/**
 * Ends a settled transaction. One rename takes the whole folder away from the place recovery reads,
 * and only then are its files deleted. A clean-up that is cut off therefore leaves either the whole
 * transaction, which recovery settles again, or a finished folder that blocks no write.
 */
export async function disposeTransaction(transaction: string): Promise<void> {
  const parent = dirname(transaction);
  const finished = await mkdtemp(resolve(parent, FINISHED_PREFIX));
  await rename(transaction, resolve(finished, basename(transaction)));
  await syncDirectory(finished);
  await syncDirectory(parent);
  await removeEarlierLeftovers(parent, finished);
  await rm(finished, { recursive: true });
}
