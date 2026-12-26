// The lock of one short transition that earlier versions took by creating a file with a process, a
// host name, and a time (ADR-0986). It never waits: a caller that can wait tries again.
import { hostname } from "node:os";

import {
  HOLDER_MESSAGES,
  holderProcess,
  holderTime,
  parseHolder,
  processEnded,
} from "./lock-holder.js";
import { acquirePublishedFileLock, type EarlierLockFile } from "./published-file-lock.js";

/** In a lock file, says that its writer holds the kernel lock for as long as the file is held. */
const KERNEL_HELD = "kernel";
/** Any earlier version's transition ends well before this; its lock file is a leftover after it. */
const EARLIER_LOCK_LEFT_MS = 60_000;
/** The shape of the lock file, which every version so far writes and reads. */
const LOCK_FILE_SCHEMA_VERSION = 1;

const MESSAGES = {
  holder: (processId: number, host: string) =>
    host === hostname()
      ? HOLDER_MESSAGES.holder(processId)
      : `${HOLDER_MESSAGES.holder(processId)} on ${host}`,
  unnamedHost: "another host",
  left: (since: Date, holder: string, path: string) =>
    `An earlier Lervo version's lock from ${since.toISOString()} is still there, held by ${holder}. ` +
    `If no Lervo process from before the last upgrade is at work, remove ${path} and try again.`,
} as const;

/** What the owner of a transition answers when its lock is not taken. */
export interface TransitionLockFailures {
  busy(cause?: unknown): Error;
  unsafe(cause?: unknown): Error;
  /** An earlier version's lock that cannot be judged; `remedy` names it, its holder, and the step. */
  left(remedy: string): Error;
}

/**
 * Whether an earlier version's lock file is a leftover. It is one only when its process has ended
 * on this host; one that is old and cannot be judged so is reported, never taken.
 */
function judge(
  path: string,
  file: EarlierLockFile,
  now: Date,
  failures: TransitionLockFailures,
): Error | null {
  const { pid, hostname: host, createdAt, heldBy } = parseHolder(file.text);
  if (heldBy === KERNEL_HELD) return null;
  const since = holderTime(createdAt) ?? file.modifiedAt;
  if (now.getTime() - since <= EARLIER_LOCK_LEFT_MS) return failures.busy();
  const processId = holderProcess(pid);
  if (host === hostname() && processId !== null && processEnded(processId)) return null;
  throw failures.left(
    MESSAGES.left(
      new Date(since),
      processId === null
        ? HOLDER_MESSAGES.unnamedHolder
        : MESSAGES.holder(processId, typeof host === "string" ? host : MESSAGES.unnamedHost),
      path,
    ),
  );
}

/** Takes the lock at `path` or fails at once with one of `failures`; the answer lets it go. */
export function acquireTransitionLock(
  path: string,
  now: Date,
  failures: TransitionLockFailures,
): Promise<() => Promise<void>> {
  return acquirePublishedFileLock({
    path,
    describe: () =>
      `${JSON.stringify({ schemaVersion: LOCK_FILE_SCHEMA_VERSION, pid: process.pid, hostname: hostname(), createdAt: now.toISOString(), heldBy: KERNEL_HELD })}\n`,
    judgeEarlier: (file) => judge(path, file, now, failures),
    busy: failures.busy,
    unsafe: failures.unsafe,
    waitMs: 0,
  });
}
