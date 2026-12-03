// One process at a time changes which event schema a repository writes, and recovers a change that was
// cut off. The lock is the kernel's, so it ends with its process: whoever holds it knows that nobody
// else is still at work, and that a pending transaction was left behind.
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  eventWriterActivationTransactionName,
  recoverEventWriterActivation,
  resolveProjectPaths,
} from "@lervo/project";
import { isSqliteLockContention, withSqliteFileLock } from "@lervo/sqlite-connection";

/** An activation holds the lock while it copies the event database first. */
export const EVENT_WRITER_LOCK_WAIT_MS = 60_000;

/** Another process is changing the event writer, and had not finished when the wait ended. */
export class EventWriterActivationRunningError extends Error {
  readonly code = "event_writer_activation_running";
  constructor(options?: ErrorOptions) {
    super("Another process is activating this repository's event writer.", options);
    this.name = "EventWriterActivationRunningError";
  }
}

export async function withEventWriterLock<T>(
  repositoryRoot: string,
  work: () => Promise<T>,
  { waitMs = EVENT_WRITER_LOCK_WAIT_MS }: { readonly waitMs?: number } = {},
): Promise<T> {
  const path = resolve(resolveProjectPaths(repositoryRoot).data, "event-contract.lock");
  let held = false;
  try {
    return await withSqliteFileLock(
      path,
      () => {
        held = true;
        return work();
      },
      { waitMs },
    );
  } catch (error) {
    if (!held && isSqliteLockContention(error))
      throw new EventWriterActivationRunningError({ cause: error });
    throw error;
  }
}

async function pending(repositoryRoot: string): Promise<boolean> {
  const { data } = resolveProjectPaths(repositoryRoot);
  try {
    await lstat(resolve(data, eventWriterActivationTransactionName));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Finishes or takes back an activation a process left behind when it ended; most have none. */
export async function recoverLeftActivation(
  repositoryRoot: string,
  options: { readonly waitMs?: number } = {},
): Promise<void> {
  if (!(await pending(repositoryRoot))) return;
  await withEventWriterLock(
    repositoryRoot,
    () => recoverEventWriterActivation(repositoryRoot),
    options,
  );
}
