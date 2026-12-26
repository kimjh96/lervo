// One preparation of a repository's coordination home at a time (ADR-0222, ADR-1002).
import { resolve } from "node:path";

import {
  HOLDER_MESSAGES,
  holderProcess,
  holderTime,
  lockLeft,
  parseHolder,
  processEnded,
} from "./lock-holder.js";
import { acquirePublishedFileLock, type EarlierLockFile } from "./published-file-lock.js";
import { ProjectStorageError } from "./types.js";

/** The lock's name in the coordination home; while it is there, the home is not known ready. */
export const INITIALIZATION_LOCK = ".initializing.lock";
/** A busy repository may prepare its home for several seconds; no preparation takes this long. */
const INITIALIZATION_WAIT_MS = 15_000;
/** An earlier version refuses a file with any other shape or with one more field. */
const LOCK_FILE_SCHEMA_VERSION = 1;

const MESSAGES = {
  busy: (holder: string) =>
    `Repository coordination is being prepared by ${holder}. Try again when it ends.`,
  unsafe: (path: string) =>
    `The repository coordination initialization lock is not a private file that Lervo wrote. ` +
    `Look at ${path}, remove it, and try again.`,
} as const;

const busy = (holder: string, cause?: unknown) =>
  new ProjectStorageError("coordination_busy", MESSAGES.busy(holder), { cause });

/**
 * Whether an earlier version's lock file is a leftover: its process has ended. A young one is
 * waited for. An old one whose process still runs, or that names none, is reported and never taken:
 * its number may have gone to another process, and nothing in the file tells the two apart.
 */
function judge(
  path: string,
  file: EarlierLockFile,
  unsafe: (cause?: unknown) => Error,
): Error | null {
  if (file.shared) throw unsafe();
  const written = parseHolder(file.text);
  const processId = holderProcess(written.processId);
  if (processId !== null && processEnded(processId)) return null;
  const holder =
    processId === null ? HOLDER_MESSAGES.unnamedHolder : HOLDER_MESSAGES.holder(processId);
  const since = holderTime(written.createdAt) ?? file.modifiedAt;
  const age = Date.now() - since;
  if (age >= 0 && age < INITIALIZATION_WAIT_MS) return busy(holder);
  throw lockLeft(since, holder, path);
}

/** Takes the lock of the coordination home at `root`, or fails once the wait is over. */
export function acquireInitializationLock(root: string): Promise<() => Promise<void>> {
  const path = resolve(root, INITIALIZATION_LOCK);
  const unsafe = (cause?: unknown) =>
    new ProjectStorageError("coordination_home_invalid", MESSAGES.unsafe(path), {
      cause,
      remedy: MESSAGES.unsafe(path),
    });
  return acquirePublishedFileLock({
    path,
    describe: () =>
      `${JSON.stringify({ schemaVersion: LOCK_FILE_SCHEMA_VERSION, processId: process.pid, createdAt: new Date().toISOString() })}\n`,
    judgeEarlier: (file) => judge(path, file, unsafe),
    busy: (cause) => busy(HOLDER_MESSAGES.unnamedHolder, cause),
    unsafe,
    waitMs: INITIALIZATION_WAIT_MS,
  });
}
