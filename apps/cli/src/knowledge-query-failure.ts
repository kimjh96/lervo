import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { CommandFailure } from "./command-error-output.js";

/** The code of a query that stopped because another process held a SQLite store it reads. */
export const KNOWLEDGE_QUERY_STORE_BUSY = "knowledge_query_store_busy";

/**
 * The failure a query reports once its arguments were accepted. Lock contention on a SQLite
 * store is named with a fixed code, SQLite's own extended result code, and the retry that can
 * succeed once the other writer finishes. Every other failure is reported as itself.
 */
export function knowledgeQueryFailure(error: unknown): unknown {
  if (!isSqliteLockContention(error)) return error;
  const sqliteCode = (error as { errcode: number }).errcode;
  return new CommandFailure(
    KNOWLEDGE_QUERY_STORE_BUSY,
    `Lervo could not finish the query because another Lervo process held a lock on a store the query uses (SQLite result code ${sqliteCode}). Run the same query again.`,
    { sqliteCode },
    { cause: error },
  );
}
