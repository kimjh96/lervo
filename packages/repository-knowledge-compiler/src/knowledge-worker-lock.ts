import { randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  fsyncSync,
  chmodSync,
} from "node:fs";
import { mkdir, lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockBytes(path: string): { bytes: string; modifiedAt: number } | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024) throw new Error("Unsafe knowledge worker lock.");
      return { bytes: readFileSync(fd, "utf8"), modifiedAt: stat.mtimeMs };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function serialized<T>(path: string, run: () => T): T {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error("Unsafe knowledge worker guard.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  chmodSync(path, 0o600);
  try {
    db.exec("BEGIN IMMEDIATE");
    const value = run();
    db.exec("COMMIT");
    return value;
  } finally {
    db.close();
  }
}

/**
 * How long a lock without a readable owner is left alone: an older version that made the lock first
 * may still write its name into it.
 */
const OWNER_WRITE_GRACE_MILLISECONDS = 5000;

/**
 * Makes the lock with its owner already in it. A process that dies here leaves either no lock or a
 * whole one, and the draft it may leave is replaced by the next one. A rename replaces a lock that
 * is there, so only the holder of the guard that found none may call this. A hard link would refuse
 * instead, but not every disk can make one.
 */
function publishLock(path: string, token: string): void {
  const draft = `${path}.draft`;
  rmSync(draft, { force: true });
  try {
    const fd = openSync(
      draft,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, token);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(draft, path);
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
}

/** Serialize stale reclamation, respect legacy PID locks, and release only the exact acquired token. */
export async function acquireKnowledgeWorkerLock(
  root: string,
): Promise<(() => Promise<void>) | null> {
  let directory = root;
  for (const part of [".lervo", "state"]) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Unsafe knowledge worker state directory.");
  }
  const path = resolve(directory, "knowledge-worker.lock");
  const guard = resolve(directory, "knowledge-worker-lock.sqlite");
  const token = `${process.pid}\n${randomUUID()}\n`;
  const acquired = serialized(guard, () => {
    const current = lockBytes(path);
    if (current) {
      const owner = Number(current.bytes.split("\n")[0]);
      if (!Number.isSafeInteger(owner) || owner < 1) {
        if (Date.now() - current.modifiedAt < OWNER_WRITE_GRACE_MILLISECONDS) return false;
        // Older versions made the lock first and named its owner after. One that died in between
        // left it empty, and nobody holds it. Any other content is not Lervo's to remove.
        if (current.bytes !== "") throw new Error("The knowledge worker lock owner is invalid.");
      } else if (alive(owner)) return false;
      rmSync(path);
    }
    publishLock(path, token);
    return true;
  });
  if (!acquired) return null;
  let released = false;
  return async () => {
    if (released) return;
    serialized(guard, () => {
      if (lockBytes(path)?.bytes === token) rmSync(path);
    });
    released = true;
  };
}
