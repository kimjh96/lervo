// One workforce transition at a time. The kernel holds the lock, through SQLite, on a file beside
// the lock file, and drops it when its holder dies, so no crash, reused process number, or changed
// host name leaves it held (ADR-0986). The lock file itself stays for Lervo versions from before
// that, which know no other lock and still run in open sessions after an upgrade.
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";

import {
  acquireSqliteFileLock,
  isSqliteLockContention,
  OWNER_ONLY_FILE_MODE,
} from "@lervo/sqlite-connection";

import { AgentWorkforceError } from "./types.js";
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
  holder: (pid: number, host: string) =>
    host === hostname() ? `process ${pid}` : `process ${pid} on ${host}`,
  left: (since: Date, holder: string, path: string) =>
    `An earlier Lervo version's lock from ${since.toISOString()} is still there, held by ${holder}. ` +
    `If no Lervo process from before the last upgrade is at work, remove ${path} and try again.`,
} as const;

interface LockFile {
  /** What the file says of its writer; empty when it is empty or unreadable. */
  written: { pid?: unknown; hostname?: unknown; createdAt?: unknown; heldBy?: unknown };
  modifiedAt: number;
  /** Tells this file from any other that takes its name later; a rename keeps it. */
  identity: string;
}

/** Beside the lock file, where only the holder of the kernel lock puts a file in or out of place. */
const sparePath = (path: string) => `${path}.next`;

const identityOf = (info: BigIntStats) => [info.dev, info.ino, info.mtimeNs, info.size].join(":");

const busy = (cause?: unknown): never => fail("workforce_busy", MESSAGES.busy, cause);

/** Reads the lock file through one handle, so what is judged and its identity are one file's. */
async function readLockFile(path: string): Promise<LockFile | null> {
  let handle;
  try {
    // Without waiting: a pipe at this path would otherwise hold the open until someone writes it.
    handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") fail("workforce_state_invalid", MESSAGES.unsafe, error);
    throw error;
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > MAXIMUM_LOCK_FILE_BYTES)
      fail("workforce_state_invalid", MESSAGES.unsafe);
    return {
      written: parseWritten(await handle.readFile("utf8")),
      modifiedAt: Number(info.mtimeMs),
      identity: identityOf(info),
    };
  } finally {
    await handle.close();
  }
}

function parseWritten(text: string): LockFile["written"] {
  try {
    return (JSON.parse(text) as LockFile["written"] | null) ?? {};
  } catch {
    return {};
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
    if (host !== hostname() || !processEnded(pid)) {
      const remedy = MESSAGES.left(
        new Date(since),
        typeof pid === "number" ? MESSAGES.holder(pid, String(host)) : MESSAGES.unnamedHolder,
        path,
      );
      throw new AgentWorkforceError("workforce_lock_left", remedy, { remedy });
    }
  }
  await removeJudged(path, file);
}

/**
 * Removes the lock file that was judged and no other. An earlier version, which does not know the
 * kernel lock, may have cleared that file and taken the lock with its own since, so the name alone
 * says nothing: the file is moved aside in one step and looked at there. Another file is put back,
 * never over a newer one, and the lock reads as held.
 */
async function removeJudged(path: string, judged: LockFile): Promise<void> {
  const aside = sparePath(path);
  // A crash between the link and its cleanup leaves two names of one file, and a rename between
  // those does nothing and reports success.
  await rm(aside, { force: true });
  try {
    await rename(path, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    if (identityOf(await lstat(aside, { bigint: true })) === judged.identity) return;
    await link(aside, path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    busy();
  } finally {
    await rm(aside, { force: true });
  }
}

/** Puts the whole lock file in place at once, so no crash leaves an empty one. */
async function publish(path: string, now: Date): Promise<void> {
  const next = sparePath(path);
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
