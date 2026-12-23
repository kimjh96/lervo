import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { canonicalJson } from "./integrity.js";

/** ADR-0716 section 7: private, rebuildable suspicion state. */
export const DOCUMENT_FRESHNESS_SUSPICION_ROOT = ".lervo/state/knowledge/freshness-suspicions";
export const MAXIMUM_SUSPICION_FILE_BYTES = 8 * 1024 * 1024;
/** Short, because the commit gate has 500 ms in all. */
const STORE_LOCK_WAIT_MS = 200;

/**
 * Every read, change, and write of the store holds one lock, so the commit gate, the turn end,
 * `confirm`, and the resident never lose each other's sets. A wait that runs out throws, and the
 * caller reports the check as unchecked (`store_unavailable`).
 */
export async function withSuspicionStoreLock<T>(
  root: string,
  update: () => Promise<T>,
): Promise<T> {
  await mkdir(resolve(root, DOCUMENT_FRESHNESS_SUSPICION_ROOT), { recursive: true, mode: 0o700 });
  return withSqliteFileLock(
    resolve(root, `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/store.lock`),
    update,
    {
      waitMs: STORE_LOCK_WAIT_MS,
    },
  );
}

export async function writeSuspicionFile(
  root: string,
  relative: string,
  value: unknown,
): Promise<void> {
  const bytes = canonicalJson(value);
  if (Buffer.byteLength(bytes) > MAXIMUM_SUSPICION_FILE_BYTES)
    throw Object.assign(new Error("Freshness suspicion capacity exceeded."), {
      code: "freshness_suspicion_capacity",
    });
  const path = resolve(root, relative);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
