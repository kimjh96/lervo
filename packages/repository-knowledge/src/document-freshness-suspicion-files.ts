import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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

/** Why a state file that exists gave nothing: it could not be read now, or it holds no state. */
export type SuspicionFileUnreadable = "read_failed" | "content_invalid";

/** A state file's JSON. Only a file that does not exist is `absent`; any other failure is named. */
export async function readSuspicionFile(
  root: string,
  relative: string,
): Promise<
  | { status: "read"; value: unknown }
  | { status: "absent" }
  | { status: "unreadable"; reason: SuspicionFileUnreadable }
> {
  let text: string;
  try {
    const path = resolve(root, relative);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > MAXIMUM_SUSPICION_FILE_BYTES)
      return { status: "unreadable", reason: "content_invalid" };
    text = await readFile(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "absent" }
      : { status: "unreadable", reason: "read_failed" };
  }
  try {
    return { status: "read", value: JSON.parse(text) as unknown };
  } catch {
    return { status: "unreadable", reason: "content_invalid" };
  }
}

/** A stored count: zero before the store counted it, null when what it holds is no count. */
export function storedCount(value: unknown): number | null {
  if (value === undefined) return 0;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null;
}

/** Adds to a count; an unknown count stays unknown. */
export function addToCount(count: number | null, added: number): number | null {
  return count === null ? null : count + added;
}

/**
 * Gives a damaged state file a second name beside it, so the write that follows replaces only the
 * first. The file is never absent in between, which would read as an empty store. The name holds
 * the file's inode, so a retry after a failed write finds the name it made. A link or a folder is
 * nothing Lervo wrote, so it is refused.
 */
export async function keepDamagedSuspicionFile(root: string, relative: string): Promise<void> {
  const path = resolve(root, relative);
  const stat = await lstat(path);
  if (!stat.isFile())
    throw Object.assign(new Error("Freshness suspicion state is not a file."), {
      code: "freshness_suspicions_unreadable",
    });
  try {
    await link(path, path.replace(/\.json$/u, `.damaged-${stat.ino}.json`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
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
