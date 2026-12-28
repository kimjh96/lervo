// The named values stored beside the relation web's rows.
import type { DatabaseSync } from "node:sqlite";

import { rows, text } from "./relation-web-store-rows.js";

export function storedMeta(database: DatabaseSync, key: string): string | null {
  const [row] = rows(
    database,
    "SELECT value FROM meta WHERE key IN (SELECT value FROM json_each(?))",
    [key],
  );
  return row === undefined ? null : text(row, "value");
}

/** Stores the value of `key`, or none for null. */
export function storeMeta(database: DatabaseSync, key: string, value: string | null): void {
  if (value === null) database.prepare("DELETE FROM meta WHERE key = ?").run(key);
  else database.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)").run(key, value);
}

/** The time and revision every release writes with a web, so what else is stored can name its web. */
export interface StoredBuild {
  builtAt: string | null;
  observedRevision: string | null;
}

export const storedBuild = (database: DatabaseSync): StoredBuild => ({
  builtAt: storedMeta(database, "builtAt"),
  observedRevision: storedMeta(database, "observedRevision"),
});
