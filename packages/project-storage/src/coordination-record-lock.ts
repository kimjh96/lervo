// One transition of a coordination record at a time (ADR-1001). The lock is a symbolic link whose
// target is the holder's description, so it appears whole or not at all, a crash never leaves an
// unnamed one, and an earlier version, which creates a file at the same path, still finds it taken.
import { lstat, readFile, readlink, rm, symlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { isSqliteLockContention, withSqliteFileLock } from "@lervo/sqlite-connection";

import { ProjectStorageError } from "./types.js";

const execute = promisify(execFile);

/** The kernel lock of a repository under which a lock left behind is judged and removed. */
const RECOVERY_LOCK = "record-lock-recovery.sqlite";
/** Version 1 is an earlier release's file, which does not say when its process started. */
const LOCK_SCHEMA_VERSION = 2;
const MAXIMUM_LOCK_BYTES = 1_024;
/** Every transition ends well before this, so an older lock is looked at more closely. */
const ORDINARY_HOLD_MS = 60_000;
/** `ps` gives a start in whole seconds, and Node notes its own a moment after it. */
const START_TOLERANCE_MS = 2_000;
const PROCESS_START_TIMEOUT_MS = 2_000;
/** `ps` writes the zone the host has now and Node reads with the one it started in; both get this. */
const PROCESS_START_ZONE = "UTC";

/** What a person reads when the lock is not taken, each beside its fixed code. */
const MESSAGES = {
  unnamedHolder: "a process it does not name",
  holder: (processId: number) => `process ${processId}`,
  busy: (holder: string) =>
    `Another repository coordination transition is in progress, held by ${holder}. Try again when it ends.`,
  left: (since: Date, holder: string, path: string) =>
    `A repository coordination lock from ${since.toISOString()} is still there, held by ${holder}, ` +
    `and Lervo cannot tell whether that is still at work. If no Lervo process is, remove ${path} and try again.`,
} as const;

interface Lock {
  processId: number | null;
  /** When the holder's process started, or null when the lock does not say. */
  startedAt: number | null;
  createdAt: number;
}

const time = (value: unknown): number | null => {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

function parsed(text: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

/** `readlink` answers EINVAL when the link goes, or a file takes its place, while it is read. */
const LET_GO_CODES: readonly unknown[] = ["ENOENT", "EINVAL"];

/** The lock at `path`, or null when its holder has let it go. */
async function readLock(path: string): Promise<Lock | null> {
  try {
    const info = await lstat(path);
    const text = info.isSymbolicLink()
      ? await readlink(path)
      : info.isFile() && info.size <= MAXIMUM_LOCK_BYTES
        ? await readFile(path, "utf8")
        : "";
    const { processId, startedAt, createdAt } = parsed(text);
    return {
      processId:
        typeof processId === "number" && Number.isSafeInteger(processId) && processId > 0
          ? processId
          : null,
      startedAt: time(startedAt),
      // A file's time has a fraction that the clock's does not, so a new file would be from later.
      createdAt: time(createdAt) ?? Math.floor(info.mtimeMs),
    };
  } catch (error) {
    if (LET_GO_CODES.includes((error as NodeJS.ErrnoException).code)) return null;
    throw error;
  }
}

function processEnded(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** When the process that has this number now started, or null when `ps` cannot say. */
async function processStartedAt(processId: number): Promise<number | null> {
  try {
    const { stdout } = await execute("ps", ["-o", "lstart=", "-p", String(processId)], {
      env: { ...process.env, LC_ALL: "C", TZ: PROCESS_START_ZONE },
      timeout: PROCESS_START_TIMEOUT_MS,
    });
    return time(`${stdout.trim()} ${PROCESS_START_ZONE}`);
  } catch {
    return null;
  }
}

/**
 * Whether the lock's holder has ended. A process that started after the holder did and has its
 * number now is another one. A holder that may still be at work is a failure that names it, and
 * one that cannot be told either way names the file and the next step too; neither is ever taken.
 */
async function assertLeftBehind(path: string, lock: Lock): Promise<void> {
  const { processId, startedAt, createdAt } = lock;
  if (processId !== null && processEnded(processId)) return;
  const holder = processId === null ? MESSAGES.unnamedHolder : MESSAGES.holder(processId);
  const age = Date.now() - createdAt;
  if (age >= 0 && age <= ORDINARY_HOLD_MS)
    throw new ProjectStorageError("coordination_busy", MESSAGES.busy(holder));
  if (processId !== null && startedAt !== null) {
    const numberTakenAt = await processStartedAt(processId);
    if (numberTakenAt !== null) {
      if (numberTakenAt > startedAt + START_TOLERANCE_MS) return;
      throw new ProjectStorageError("coordination_busy", MESSAGES.busy(holder));
    }
  }
  throw new ProjectStorageError(
    "coordination_lock_left",
    MESSAGES.left(new Date(createdAt), holder, path),
  );
}

/**
 * Removes a lock whose holder has ended, or throws. Whoever removes one holds the recovery lock and
 * judges the lock again under it. Only an ended holder's lock is removed, and an ended holder
 * removes nothing, so the lock that was judged is the one that goes.
 */
async function clearLeftBehind(path: string): Promise<void> {
  const seen = await readLock(path);
  if (seen === null) return;
  await assertLeftBehind(path, seen);
  try {
    await withSqliteFileLock(resolve(dirname(path), RECOVERY_LOCK), async () => {
      const lock = await readLock(path);
      if (lock === null) return;
      await assertLeftBehind(path, lock);
      await rm(path, { force: true });
    });
  } catch (error) {
    if (!isSqliteLockContention(error)) throw error;
    throw new ProjectStorageError("coordination_busy", MESSAGES.busy(MESSAGES.unnamedHolder), {
      cause: error,
    });
  }
}

async function take(path: string): Promise<boolean> {
  try {
    await symlink(
      JSON.stringify({
        schemaVersion: LOCK_SCHEMA_VERSION,
        processId: process.pid,
        startedAt: new Date(performance.timeOrigin).toISOString(),
        createdAt: new Date().toISOString(),
      }),
      path,
    );
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** Takes the lock at `path` or fails at once with its holder; the answer lets it go. */
export async function acquireRecordLock(path: string): Promise<() => Promise<void>> {
  if (!(await take(path))) {
    await clearLeftBehind(path);
    if (!(await take(path)))
      throw new ProjectStorageError("coordination_busy", MESSAGES.busy(MESSAGES.unnamedHolder));
  }
  return () => rm(path, { force: true });
}
