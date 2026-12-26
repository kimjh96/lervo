// One workforce transition at a time. The kernel holds the lock, through SQLite, on a file beside
// the lock file, and drops it when its holder dies, so no crash, reused process number, or changed
// host name leaves it held (ADR-0986). The lock file itself stays for Lervo versions from before
// that, which know no other lock and still run in open sessions after an upgrade.
import { link, lstat, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";

import {
  acquireSqliteFileLock,
  isSqliteLockContention,
  OWNER_ONLY_FILE_MODE,
} from "@lervo/sqlite-connection";

import { fail, validTime } from "./workforce-state-validation.js";

/** In a lock file, says that its writer holds the kernel lock for as long as the file is held. */
const KERNEL_HELD = "kernel";
/** Any earlier version's transition ends well before this; its lock file is a leftover after it. */
const EARLIER_LOCK_LEFT_MS = 60_000;
const MAXIMUM_LOCK_FILE_BYTES = 4_096;
/** The shape of the lock file, which every version so far writes and reads. */
const LOCK_FILE_SCHEMA_VERSION = 1;

/** What a person reads when the lock is not taken, each beside its fixed code. */
const MESSAGES = {
  busy: "Another workforce transition is in progress.",
  unsafe: "The workforce lock file is unsafe.",
  unnamedHolder: "a process it does not name",
  holder: (pid: number, host: string) => `process ${pid} on ${host}`,
  left: (since: Date, holder: string, path: string) =>
    `An earlier Lervo version's lock from ${since.toISOString()} is still there, held by ${holder}. ` +
    `If no Lervo process from before the last upgrade is at work, remove ${path} and try again.`,
} as const;

interface LockFile {
  /** What the file says of its writer; empty when it is empty or unreadable. */
  written: { pid?: unknown; hostname?: unknown; createdAt?: unknown; heldBy?: unknown };
  modifiedAt: number;
}

const busy = (cause?: unknown): never => fail("workforce_busy", MESSAGES.busy, cause);

async function readLockFile(path: string): Promise<LockFile | null> {
  let text: string;
  let modifiedAt: number;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAXIMUM_LOCK_FILE_BYTES)
      fail("workforce_state_invalid", MESSAGES.unsafe);
    modifiedAt = info.mtimeMs;
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return { written: (JSON.parse(text) as LockFile["written"] | null) ?? {}, modifiedAt };
  } catch {
    return { written: {}, modifiedAt };
  }
}

function processEnded(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Removes a lock file nobody holds. Only the holder of the kernel lock calls this, so a file whose
 * writer held that lock too is always a leftover. An earlier version's file may still be held: it
 * goes only when its process has ended on this host, and one that is old and cannot be judged so is
 * reported with its holder and the next step instead of being taken.
 */
async function clearLeftover(path: string, now: Date): Promise<void> {
  const file = await readLockFile(path);
  if (file === null) return;
  const { pid, hostname: host, createdAt, heldBy } = file.written;
  if (heldBy !== KERNEL_HELD) {
    const since = validTime(createdAt) ? Date.parse(createdAt) : file.modifiedAt;
    if (now.getTime() - since <= EARLIER_LOCK_LEFT_MS) busy();
    if (host !== hostname() || !processEnded(pid))
      fail(
        "workforce_lock_left",
        MESSAGES.left(
          new Date(since),
          typeof pid === "number" ? MESSAGES.holder(pid, String(host)) : MESSAGES.unnamedHolder,
          path,
        ),
      );
  }
  await rm(path, { force: true });
}

/** Puts the whole lock file in place at once, so no crash leaves an empty one. */
async function publish(path: string, now: Date): Promise<void> {
  const next = `${path}.next`;
  await rm(next, { force: true });
  try {
    await writeFile(
      next,
      `${JSON.stringify({ schemaVersion: LOCK_FILE_SCHEMA_VERSION, pid: process.pid, hostname: hostname(), createdAt: now.toISOString(), heldBy: KERNEL_HELD })}\n`,
      { flag: "wx", mode: OWNER_ONLY_FILE_MODE, flush: true },
    );
    await link(next, path);
  } catch (error) {
    // An earlier version took the lock between the look and the link.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") busy(error);
    throw error;
  } finally {
    await rm(next, { force: true });
  }
}

/** Takes the lock at `path` or ends `workforce_busy` at once; the answer lets it go. */
export async function acquireLock(path: string, now: Date): Promise<() => Promise<void>> {
  let release: () => void;
  try {
    release = await acquireSqliteFileLock(`${path}.sqlite`, { waitMs: 0 });
  } catch (error) {
    if (isSqliteLockContention(error)) busy(error);
    throw error;
  }
  try {
    await clearLeftover(path, now);
    await publish(path, now);
  } catch (error) {
    release();
    throw error;
  }
  return async () => {
    try {
      await rm(path, { force: true });
    } finally {
      release();
    }
  };
}
