import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/** Its leading dot keeps it out of every listing, whose names are record IDs. */
const SETTLED_RECORDS_FILE = ".settled-records.json";
const SCHEMA_VERSION = 1;

/**
 * The IDs of the collection's records that reached a final state, as an earlier listing found
 * them. The set is rebuildable: a missing or unreadable file is empty, and the listing that finds
 * it so reads every record once and writes it again. It lives inside the collection's directory,
 * so whatever clears the records clears it too.
 */
export async function readSettledRecordIds(directory: string): Promise<ReadonlySet<string>> {
  try {
    const stored = JSON.parse(await readFile(resolve(directory, SETTLED_RECORDS_FILE), "utf8")) as {
      schemaVersion?: unknown;
      recordIds?: unknown;
    };
    if (stored.schemaVersion !== SCHEMA_VERSION || !Array.isArray(stored.recordIds))
      return new Set();
    return new Set(stored.recordIds.filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

/**
 * Replaces the set. Two listings that write at once each write IDs that are settled, so either
 * result is right and the next listing adds what is missing. A failed write changes no answer: the
 * records were read, and the next listing reads them again.
 */
export async function writeSettledRecordIds(
  directory: string,
  recordIds: readonly string[],
): Promise<void> {
  const path = resolve(directory, SETTLED_RECORDS_FILE);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, recordIds: [...recordIds].sort() })}\n`,
      { mode: 0o600, flag: "wx" },
    );
    await rename(temporary, path);
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
