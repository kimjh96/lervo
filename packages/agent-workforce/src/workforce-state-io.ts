import { loadProjectManifest } from "@lervo/project";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { mkdir, lstat, readFile, open, rm } from "node:fs/promises";

import { replaceFile } from "@lervo/filesystem-durability";
import { resolve } from "node:path";
import {
  MAXIMUM_STATE_BYTES,
  fail,
  validTime,
  STALE_LOCK_MS,
} from "./workforce-state-validation.js";
import { AgentWorkforceError, type WorkforceEvent, type WorkforceEventRecorder } from "./types.js";
import { constants } from "node:fs";
import { hostname } from "node:os";

export async function state(root: string, options: { readOnly?: boolean } = {}) {
  const manifest = await loadProjectManifest(root);
  const base = (await resolveRepositoryCoordinationHome(root, options)).workforce;
  if (options.readOnly !== true)
    await mkdir(resolve(base, "assignments"), { recursive: true, mode: 0o700 });
  return { base, manifest };
}

export async function readBounded(path: string): Promise<string | null> {
  try {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > MAXIMUM_STATE_BYTES ||
      (process.platform !== "win32" && (info.mode & 0o077) !== 0)
    )
      fail("workforce_state_invalid", "A workforce state file is unsafe.");
    return readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (error instanceof AgentWorkforceError) throw error;
    fail("workforce_state_invalid", "A workforce state file could not be read.", error);
  }
}

export async function acquireLock(path: string, now: Date): Promise<() => Promise<void>> {
  const create = async () => {
    const handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(
      `${JSON.stringify({ schemaVersion: 1, pid: process.pid, hostname: hostname(), createdAt: now.toISOString() })}\n`,
    );
    await handle.sync();
    return handle;
  };
  let handle;
  try {
    handle = await create();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    try {
      const lock = JSON.parse((await readBounded(path)) ?? "null") as {
        pid?: unknown;
        hostname?: unknown;
        createdAt?: unknown;
      } | null;
      const age =
        lock !== null && validTime(lock.createdAt) ? now.getTime() - Date.parse(lock.createdAt) : 0;
      let alive = true;
      if (
        lock?.hostname === hostname() &&
        typeof lock.pid === "number" &&
        Number.isSafeInteger(lock.pid)
      ) {
        try {
          process.kill(lock.pid, 0);
        } catch (processError) {
          alive = (processError as NodeJS.ErrnoException).code !== "ESRCH";
        }
      }
      if (age > STALE_LOCK_MS && !alive) {
        await rm(path);
        handle = await create();
      } else fail("workforce_busy", "Another workforce transition is in progress.");
    } catch (lockError) {
      if (lockError instanceof AgentWorkforceError) throw lockError;
      fail("workforce_busy", "The workforce lock cannot be recovered safely.", lockError);
    }
  }
  return async () => {
    await handle!.close();
    await rm(path, { force: true });
  };
}

/**
 * Replaces a workforce state file whole, owner-only, synced with its directory. Every reader
 * refuses a file past the state bound, so one oversized record would stop every listing: the write
 * is refused before any byte changes.
 */
export async function atomicWrite(path: string, content: string): Promise<void> {
  if (!workforceStateFits(content))
    fail(
      "workforce_write_failed",
      "The workforce state would exceed its bound; nothing was written.",
    );
  await replaceFile(path, content);
}

/** Whether serialized state fits a bound, by default the one every reader enforces. */
export function workforceStateFits(content: string, maximumBytes = MAXIMUM_STATE_BYTES): boolean {
  return Buffer.byteLength(content) <= maximumBytes;
}

export async function transition<T>(input: {
  path: string;
  lockPath: string;
  now: Date;
  content: string;
  event?: WorkforceEvent;
  recordEvent?: WorkforceEventRecorder;
  result: T;
  expectedBefore?: string | null;
  beforeWrite?(): Promise<void>;
}): Promise<T> {
  const release = await acquireLock(input.lockPath, input.now);
  let before: string | null;
  try {
    before = await readBounded(input.path);
    if (Object.hasOwn(input, "expectedBefore") && before !== input.expectedBefore)
      fail("agent_state_conflict", "The workforce state changed before apply.");
    await input.beforeWrite?.();
    await atomicWrite(input.path, input.content);
    try {
      if (input.recordEvent !== undefined) {
        if (input.event === undefined)
          fail("workforce_write_failed", "The workforce transition event is missing.");
        await input.recordEvent(input.event);
      }
    } catch (error) {
      if (before === null) await rm(input.path, { force: true });
      else await atomicWrite(input.path, before);
      fail("workforce_write_failed", "The workforce event failed and state was restored.", error);
    }
    return input.result;
  } finally {
    await release();
  }
}

/**
 * Retries a transition that lost a race. A transition that rereads every input under the lock can
 * pass only `workforce_busy`, so a stable refusal such as an inactive agent is not retried.
 */
export async function retryConcurrent<T>(
  operation: () => Promise<T>,
  retryCodes: readonly AgentWorkforceError["code"][] = ["workforce_busy", "agent_state_conflict"],
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (
        !(error instanceof AgentWorkforceError) ||
        !retryCodes.includes(error.code) ||
        attempt === 7
      )
        throw error;
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5 * (attempt + 1)));
    }
  }
  throw new AgentWorkforceError(
    "workforce_busy",
    "The workforce transition could not acquire a stable snapshot.",
  );
}

/** How long a conversation claim waits for the scheduler lock before it ends `workforce_busy`. */
export const CLAIM_LOCK_WAIT_MS = 3_000;
const CLAIM_LOCK_RETRY_MS = 25;

/**
 * Runs `operation` until it takes the lock, for at most `CLAIM_LOCK_WAIT_MS`. A holder can keep the
 * lock for over a second on a busy host, longer than `retryConcurrent` waits. The operation checks
 * its own deadline and signal before each try, so its caller's limit can end the wait sooner. The
 * wait is spread, so that claims waiting together do not try at the same moments.
 */
export async function waitForClaimLock<T>(operation: () => Promise<T>): Promise<T> {
  const until = performance.now() + CLAIM_LOCK_WAIT_MS;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (
        !(error instanceof AgentWorkforceError) ||
        error.code !== "workforce_busy" ||
        performance.now() >= until
      )
        throw error;
      const delay = CLAIM_LOCK_RETRY_MS * (1 + Math.random());
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, delay));
    }
  }
}
