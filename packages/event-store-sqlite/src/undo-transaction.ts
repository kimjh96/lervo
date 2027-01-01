import type { DatabaseSync } from "node:sqlite";

/**
 * Undoes what a failed transaction or savepoint wrote. SQLite undoes the whole transaction by
 * itself for some failures, such as a full disk, and then refuses `undo` because nothing is open.
 * That refusal must not take the place of the failure the caller is about to throw. A transaction
 * that did stay open is not hidden either: the connection's next `BEGIN` is refused.
 */
export function undoTransaction(database: DatabaseSync, undo: string): void {
  try {
    database.exec(undo);
  } catch {
    // The caller throws the failure that led here.
  }
}
