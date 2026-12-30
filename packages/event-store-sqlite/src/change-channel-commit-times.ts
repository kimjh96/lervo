import type { DatabaseSync } from "node:sqlite";

import type { CommitTime } from "@lervo/storage-contract";

import { eventStoreChannelLocation } from "./change-channel-layout.js";
import { runEntries } from "./change-channel-state.js";
import { sqliteRow } from "./sqlite-row.js";
import { preparedStatement } from "./statement-cache.js";

/**
 * ADR-0602: the commit-time ring. Writers record when each recent commit's events were committed,
 * by this host's clock; inspection reads it to tell how long a subscriber left an event unseen. It
 * is one row of the database it times, so a commit makes no file for it.
 */
export const COMMIT_TIMES_KEPT = 64;
const COMMIT_TIMES_KEY = "commit_times";

const isCommitTime = (entry: unknown): entry is CommitTime =>
  typeof entry === "object" &&
  entry !== null &&
  Number.isSafeInteger((entry as CommitTime).from) &&
  Number.isSafeInteger((entry as CommitTime).to) &&
  Number.isFinite((entry as CommitTime).at);

/** The kept entries; none for a store no commit was timed in, or whose row does not parse. */
export function readCommitTimes(database: DatabaseSync): CommitTime[] {
  const row = sqliteRow(
    preparedStatement(database, "SELECT value FROM store_meta WHERE key = ?").get(COMMIT_TIMES_KEY),
  );
  if (typeof row?.value !== "string") return [];
  try {
    const value = JSON.parse(row.value) as unknown;
    return Array.isArray(value) ? value.filter(isCommitTime) : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

/**
 * The latest moment the event at `seq` can have been committed: its own entry, or else the first
 * later entry's time, since it was committed before that one (an older event, or a gap a writer
 * that keeps no ring left). A stall is then judged no sooner than it is due. Null when no entry
 * is at or after `seq`.
 */
export function committedBy(times: readonly CommitTime[], seq: number): number | null {
  let later: number | null = null;
  for (const entry of times) {
    if (seq >= entry.from && seq <= entry.to) return entry.at;
    if (entry.from > seq && (later === null || entry.at < later)) later = entry.at;
  }
  return later;
}

/**
 * Records one commit's sequence range and time, only while subscribers exist, and keeps the last 64
 * commits. It runs inside the transaction it times, so SQLite's write lock keeps two writers off
 * the ring, and a commit that fails takes its entry back.
 */
export function recordCommitTime(
  database: DatabaseSync,
  databasePath: string,
  committed: { from: number; to: number },
): void {
  if (runEntries(eventStoreChannelLocation(databasePath).run).length === 0) return;
  const entries = readCommitTimes(database).filter((entry) => entry.to < committed.from);
  entries.push({ ...committed, at: Date.now() });
  preparedStatement(
    database,
    "INSERT INTO store_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(COMMIT_TIMES_KEY, JSON.stringify(entries.slice(-COMMIT_TIMES_KEPT)));
}
