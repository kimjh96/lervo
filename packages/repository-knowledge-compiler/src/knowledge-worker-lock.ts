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
} from "node:fs";
import { mkdir, lstat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  openSqliteDatabase,
  restrictSqliteFileToOwner,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

/** What a worker does while it holds a repository's lock. The lock names it for whoever finds it held. */
export const KNOWLEDGE_WORKER_LOCK_WORK = [
  "knowledge_cycle",
  "terminal_skills",
  "artifact_retention",
  "continuity",
  "owner_turns",
  "change_review",
  "change_job_retirement",
  "workspace_retention",
  "freshness_owner_operation",
  "store_view_retirement",
] as const;
export type KnowledgeWorkerLockWork = (typeof KNOWLEDGE_WORKER_LOCK_WORK)[number];

/** Who held the lock at the refused look; null for what the lock does not say. */
export interface KnowledgeWorkerLockHolder {
  pid: number | null;
  work: KnowledgeWorkerLockWork | null;
}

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
  restrictSqliteFileToOwner(path);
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

/** Its lines are the process, the token and the work; an older version writes no work. */
function holderIn(bytes: string, pid: number | null): KnowledgeWorkerLockHolder {
  const named = bytes.split("\n")[2];
  return { pid, work: KNOWLEDGE_WORKER_LOCK_WORK.find((work) => work === named) ?? null };
}

/**
 * Serialize stale reclamation, respect legacy PID locks, and release only the exact acquired token.
 * A lock someone else holds answers who.
 */
export async function acquireKnowledgeWorkerLock(
  root: string,
  work: KnowledgeWorkerLockWork,
): Promise<{ release: () => Promise<void> } | { heldBy: KnowledgeWorkerLockHolder }> {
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
  const token = `${process.pid}\n${randomUUID()}\n${work}\n`;
  const heldBy = serialized(guard, (): KnowledgeWorkerLockHolder | null => {
    const current = lockBytes(path);
    if (current) {
      const owner = Number(current.bytes.split("\n")[0]);
      if (!Number.isSafeInteger(owner) || owner < 1) {
        if (Date.now() - current.modifiedAt < OWNER_WRITE_GRACE_MILLISECONDS)
          return holderIn(current.bytes, null);
        // Older versions made the lock first and named its owner after. One that died in between
        // left it empty, and nobody holds it. Any other content is not Lervo's to remove.
        if (current.bytes !== "") throw new Error("The knowledge worker lock owner is invalid.");
      } else if (alive(owner)) return holderIn(current.bytes, owner);
      rmSync(path);
    }
    publishLock(path, token);
    return null;
  });
  if (heldBy !== null) return { heldBy };
  let released = false;
  return {
    release: async () => {
      if (released) return;
      serialized(guard, () => {
        if (lockBytes(path)?.bytes === token) rmSync(path);
      });
      released = true;
    },
  };
}
