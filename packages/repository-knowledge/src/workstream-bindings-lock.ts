import { resolve } from "node:path";

import { isSqliteLockContention, withSqliteFileLock } from "@lervo/sqlite-connection";

import { WORKSTREAM_BRANCH_BINDINGS_PATH } from "./workstream-branch-bindings.js";

/** Local only: the lock every writer of the workstream selection files holds. */
export const WORKSTREAM_BINDINGS_LOCK_PATH = `${WORKSTREAM_BRANCH_BINDINGS_PATH}.lock`;

/** Another process held the workstream bindings lock for the whole wait. */
export class WorkstreamBindingsBusyError extends Error {
  readonly code = "workstream_bindings_busy";

  constructor(options: { cause: unknown }) {
    super("Another Lervo process held the workstream bindings lock for the whole wait.", options);
  }
}

/**
 * Runs a read, change, and write of the workstream selection files while holding their one lock,
 * so two checkouts, or a checkout and Hub replication, never lose each other's binding. The
 * branch and the conversation bindings share it, because one selection may write both. A wait
 * that runs out throws `WorkstreamBindingsBusyError`.
 */
export async function withWorkstreamBindingsLock<T>(
  repositoryRoot: string,
  update: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  try {
    return await withSqliteFileLock(
      resolve(repositoryRoot, WORKSTREAM_BINDINGS_LOCK_PATH),
      update,
      options,
    );
  } catch (error) {
    if (isSqliteLockContention(error)) throw new WorkstreamBindingsBusyError({ cause: error });
    throw error;
  }
}
