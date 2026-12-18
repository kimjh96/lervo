import type { StatementSync } from "node:sqlite";

/** A value bound to a statement. The Node 22.13 type definitions do not export it. */
type SqliteValue = null | number | bigint | string | Uint8Array;

/**
 * The rows `statement` returns, holding the statement until the iteration ends or is closed. On
 * Node 22.13, the oldest the CLI supports, an iterator does not keep its statement alive, so a
 * garbage collection while the rows are read finalizes it: the next row throws "statement has been
 * finalized" or the process crashes. Closing the iteration early, as a `break` does, closes the
 * statement's cursor.
 */
export function* iterateStatement(
  statement: Pick<StatementSync, "iterate">,
  ...parameters: SqliteValue[]
): Generator<unknown, void> {
  const owner = Symbol();
  const rows = Object.assign(statement.iterate(...parameters), {
    [owner]: statement as Pick<StatementSync, "iterate"> | undefined,
  });
  try {
    for (const row of rows) yield row;
  } finally {
    rows[owner] = undefined;
  }
}
