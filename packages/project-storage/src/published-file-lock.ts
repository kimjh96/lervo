// A lock two generations of Lervo agree on (ADR-0986, ADR-1002). The kernel holds it, through
// SQLite, on a file beside the lock file, and drops it when its holder dies. The lock file itself
// is for earlier versions, which know no other lock and still run in open sessions after an upgrade.
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import {
  acquireSqliteFileLock,
  isSqliteLockContention,
  OWNER_ONLY_FILE_MODE,
} from "@lervo/sqlite-connection";

const MAXIMUM_LOCK_FILE_BYTES = 4_096;
/** The mode bits that let anyone but the owner at a file. */
const SHARED_MODE_BITS = 0o077n;
const RETRY_MS = 10;

/** A lock file that this version did not leave, so an earlier one may still hold it. */
export interface EarlierLockFile {
  text: string;
  modifiedAt: number;
  /** Whether another user may read or write it. */
  shared: boolean;
}

export interface PublishedFileLock {
  path: string;
  /** What the file says of its holder, in the shape earlier versions read. */
  describe(): string;
  /**
   * Whether an earlier version's file is a leftover: null when it is, the failure to end with when
   * its holder may let it go soon. It throws when waiting cannot help.
   */
  judgeEarlier(file: EarlierLockFile): Error | null;
  busy(cause?: unknown): Error;
  unsafe(cause?: unknown): Error;
  /** How long to wait in all for the holder to let it go. */
  waitMs: number;
}

/** The file whose kernel lock is the lock itself. It holds no data and stays. */
const kernelName = (path: string) => `${path}.sqlite`;
/**
 * The holder's second name of its lock file, kept as long as the file. A lock file that is the same
 * file as this one was put there by a holder of the kernel lock, so whoever has that lock now knows
 * it for a leftover without judging a process.
 */
const ownName = (path: string) => `${path}.next`;
/** Where a judged file is moved to be looked at again before it goes. */
const asideName = (path: string) => `${path}.aside`;

/** Tells a file from any other that takes its name later; a rename or another link keeps it. */
const identityOf = (info: BigIntStats) => [info.dev, info.ino, info.mtimeNs, info.size].join(":");

const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;

async function identityAt(path: string): Promise<string | null> {
  try {
    return identityOf(await lstat(path, { bigint: true }));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

/**
 * What a lock file that did not open means: null when it went meanwhile, the lock's own failure when
 * what is there can never be read as one, and the system's error when it may open another time.
 */
async function unopened(lock: PublishedFileLock, error: unknown): Promise<null> {
  let info;
  try {
    info = await lstat(lock.path);
  } catch (missing) {
    if (hasCode(missing, "ENOENT")) return null;
    throw missing;
  }
  if (!info.isFile() || hasCode(error, "EACCES")) throw lock.unsafe(error);
  throw error;
}

/** Reads the lock file through one handle, so what is judged and its identity are one file's. */
async function readLockFile(
  lock: PublishedFileLock,
): Promise<{ file: EarlierLockFile; identity: string } | null> {
  let handle;
  try {
    // Without waiting: a pipe at this path would otherwise hold the open until someone writes it.
    handle = await open(
      lock.path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    return unopened(lock, error);
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > MAXIMUM_LOCK_FILE_BYTES) throw lock.unsafe();
    return {
      file: {
        text: await handle.readFile("utf8"),
        // Whole milliseconds, as the clock gives them: a fraction would date a new file later.
        modifiedAt: Number(info.mtimeMs),
        shared: process.platform !== "win32" && (info.mode & SHARED_MODE_BITS) !== 0n,
      },
      identity: identityOf(info),
    };
  } finally {
    await handle.close();
  }
}

/** Puts a file back at the lock's name, never over a newer one, and drops its other name. */
async function putBack(path: string): Promise<void> {
  const aside = asideName(path);
  try {
    await link(aside, path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    if (!hasCode(error, "EEXIST")) throw error;
  }
  await rm(aside, { force: true });
}

/**
 * Removes the lock file that was judged and no other. An earlier version, which does not know the
 * kernel lock, may have cleared that file and taken the lock with its own since, so the name alone
 * says nothing: the file is moved aside in one step and looked at there. Another file goes back.
 */
async function removeJudged(lock: PublishedFileLock, identity: string): Promise<Error | null> {
  const aside = asideName(lock.path);
  try {
    await rename(lock.path, aside);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
  if ((await identityAt(aside)) === identity) {
    await rm(aside, { force: true });
    return null;
  }
  await putBack(lock.path);
  return lock.busy();
}

/** Removes a lock file nobody holds; the failure when someone may. */
async function clearLeftover(lock: PublishedFileLock): Promise<Error | null> {
  const found = await readLockFile(lock);
  if (found === null) return null;
  if (found.identity !== (await identityAt(ownName(lock.path)))) {
    const held = lock.judgeEarlier(found.file);
    if (held !== null) return held;
  }
  return removeJudged(lock, found.identity);
}

/** Puts the whole lock file in place at once, so no crash leaves an empty one. */
async function publish(lock: PublishedFileLock): Promise<Error | null> {
  const own = ownName(lock.path);
  await rm(own, { force: true });
  try {
    await writeFile(own, lock.describe(), { flag: "wx", mode: OWNER_ONLY_FILE_MODE, flush: true });
    await link(own, lock.path);
    return null;
  } catch (error) {
    await rm(own, { force: true });
    // An earlier version took the lock between the look and the link.
    if (hasCode(error, "EEXIST")) return lock.busy(error);
    throw error;
  }
}

async function takeFile(lock: PublishedFileLock, deadline: number): Promise<void> {
  // A crash while a file was looked at left it aside: it is judged again like any other.
  await putBack(lock.path);
  for (;;) {
    const held = (await clearLeftover(lock)) ?? (await publish(lock));
    if (held === null) return;
    if (Date.now() >= deadline) throw held;
    await delay(RETRY_MS);
  }
}

/** Takes the lock, or fails once its wait is over; the answer lets it go. */
export async function acquirePublishedFileLock(
  lock: PublishedFileLock,
): Promise<() => Promise<void>> {
  const deadline = Date.now() + lock.waitMs;
  let release: () => void;
  try {
    release = await acquireSqliteFileLock(kernelName(lock.path), { waitMs: lock.waitMs });
  } catch (error) {
    if (isSqliteLockContention(error)) throw lock.busy(error);
    throw error;
  }
  try {
    await takeFile(lock, deadline);
  } catch (error) {
    release();
    throw error;
  }
  return async () => {
    try {
      // The lock file first: while it is there, its second name says whose it is.
      await rm(lock.path, { force: true });
      await rm(ownName(lock.path), { force: true });
    } finally {
      release();
    }
  };
}
