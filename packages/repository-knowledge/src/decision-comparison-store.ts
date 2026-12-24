import { chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  isSqliteUnusableFile,
  openSqliteDatabase,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import type { DecisionFinding } from "./decision-comparison-contract.js";
import { integer, optionalText, text, type Row } from "./relation-web-store-rows.js";

/**
 * ADR-0930: what was asked, answered, and settled about new decision records, private under the
 * evidence root that every worktree of the repository shares. It holds the two quoted statements
 * and the reason of each pair, never a whole record. Hooks write requests while the worker writes
 * answers, so every change is one statement or one transaction.
 */
const STATE_PATH = ".lervo/state/decision-comparisons.sqlite";
const SCHEMA_VERSION = 1;

const tables = [
  "CREATE TABLE request(checkout TEXT NOT NULL, path TEXT NOT NULL, blob TEXT NOT NULL, requested_at TEXT NOT NULL, PRIMARY KEY(checkout, path))",
  "CREATE TABLE comparison(record TEXT PRIMARY KEY, path TEXT NOT NULL, picked_at TEXT, left_out INTEGER NOT NULL, calls INTEGER NOT NULL, tokens INTEGER NOT NULL, unmeasured_calls INTEGER NOT NULL, failures INTEGER NOT NULL, reason TEXT, retry_at TEXT, updated_at TEXT NOT NULL, told_at TEXT)",
  "CREATE TABLE pair(record TEXT NOT NULL, older TEXT NOT NULL, older_hash TEXT NOT NULL, state TEXT NOT NULL, older_quote TEXT NOT NULL, new_quote TEXT NOT NULL, why TEXT NOT NULL, told_at TEXT, PRIMARY KEY(record, older))",
  "CREATE TABLE kept(older TEXT NOT NULL, older_quote TEXT NOT NULL, new_quote TEXT NOT NULL, record_path TEXT NOT NULL, reason TEXT NOT NULL, kept_at TEXT NOT NULL, PRIMARY KEY(older, older_quote, new_quote))",
  "CREATE TABLE decision_text(path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, decision_hash TEXT NOT NULL)",
  "CREATE TABLE restart(at TEXT NOT NULL)",
  "CREATE TABLE call_day(day TEXT NOT NULL, lane TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(day, lane))",
];

/** One new or changed decision record a checkout asked about; the blob is in the shared objects. */
export interface DecisionComparisonRequest {
  checkout: string;
  path: string;
  blob: string;
  requestedAt: string;
}

/**
 * How far one decision is: no `pickedAt` until its older records were chosen. A failure keeps the
 * decision not compared, with its reason, and is asked again at `retryAt`.
 */
export interface DecisionComparison {
  /** `decisionTextHash` of the new record. */
  record: string;
  path: string;
  pickedAt: string | null;
  /** Older records the pick could not be shown because the list was full. */
  leftOut: number;
  calls: number;
  tokens: number;
  /** Calls whose usage the provider did not report; their tokens are not in `tokens`. */
  unmeasuredCalls: number;
  failures: number;
  reason: string | null;
  retryAt: string | null;
  updatedAt: string;
  /** When a turn end said that the whole record could not be compared. */
  toldAt: string | null;
}

/** `picked` waits for its first judgment, `differs_once` for the confirmation. */
export type DecisionPairState = "picked" | "differs_once" | DecisionFinding["verdict"];

export interface DecisionPair {
  record: string;
  older: string;
  olderHash: string;
  state: DecisionPairState;
  olderQuote: string;
  newQuote: string;
  why: string;
  toldAt: string | null;
}

/** An agent's answer that both statements can be followed as written, with its reason. */
export interface KeptDecisionPair {
  older: string;
  olderQuote: string;
  newQuote: string;
  recordPath: string;
  reason: string;
  keptAt: string;
}

/** The store was written by another version of Lervo; it is left as it is and not read. */
export class DecisionComparisonStoreError extends Error {
  readonly code = "decision_comparison_store_version";
}

const comparisonOf = (row: Row): DecisionComparison => ({
  record: text(row, "record"),
  path: text(row, "path"),
  pickedAt: optionalText(row, "picked_at"),
  leftOut: integer(row, "left_out"),
  calls: integer(row, "calls"),
  tokens: integer(row, "tokens"),
  unmeasuredCalls: integer(row, "unmeasured_calls"),
  failures: integer(row, "failures"),
  reason: optionalText(row, "reason"),
  retryAt: optionalText(row, "retry_at"),
  updatedAt: text(row, "updated_at"),
  toldAt: optionalText(row, "told_at"),
});

const pairOf = (row: Row): DecisionPair => ({
  record: text(row, "record"),
  older: text(row, "older"),
  olderHash: text(row, "older_hash"),
  state: text(row, "state") as DecisionPairState,
  olderQuote: text(row, "older_quote"),
  newQuote: text(row, "new_quote"),
  why: text(row, "why"),
  toldAt: optionalText(row, "told_at"),
});

const requestOf = (row: Row): DecisionComparisonRequest => ({
  checkout: text(row, "checkout"),
  path: text(row, "path"),
  blob: text(row, "blob"),
  requestedAt: text(row, "requested_at"),
});

const keptOf = (row: Row): KeptDecisionPair => ({
  older: text(row, "older"),
  olderQuote: text(row, "older_quote"),
  newQuote: text(row, "new_quote"),
  recordPath: text(row, "record_path"),
  reason: text(row, "reason"),
  keptAt: text(row, "kept_at"),
});

export class DecisionComparisonStore {
  constructor(private readonly database: DatabaseSync) {}

  close(): void {
    this.database.close();
  }

  private all(sql: string, ...values: (string | number | null)[]): Row[] {
    return this.database.prepare(sql).all(...values) as Row[];
  }

  private run(sql: string, ...values: (string | number | null)[]): void {
    this.database.prepare(sql).run(...values);
  }

  /** A newer version of the same record in the same checkout replaces the older request. */
  request(entry: DecisionComparisonRequest): void {
    this.run(
      "INSERT INTO request VALUES (?, ?, ?, ?) ON CONFLICT(checkout, path) DO UPDATE SET blob = excluded.blob, requested_at = excluded.requested_at WHERE blob <> excluded.blob",
      entry.checkout,
      entry.path,
      entry.blob,
      entry.requestedAt,
    );
  }

  requests(checkout?: string): DecisionComparisonRequest[] {
    const order = "ORDER BY requested_at, path";
    return (
      checkout === undefined
        ? this.all(`SELECT * FROM request ${order}`)
        : this.all(`SELECT * FROM request WHERE checkout = ? ${order}`, checkout)
    ).map(requestOf);
  }

  /** Drops the request read as `entry`; one replaced meanwhile stays. */
  settleRequest(entry: DecisionComparisonRequest): void {
    this.run(
      "DELETE FROM request WHERE checkout = ? AND path = ? AND blob = ?",
      entry.checkout,
      entry.path,
      entry.blob,
    );
  }

  comparison(record: string): DecisionComparison | null {
    const [row] = this.all("SELECT * FROM comparison WHERE record = ?", record);
    return row === undefined ? null : comparisonOf(row);
  }

  comparisons(): DecisionComparison[] {
    return this.all("SELECT * FROM comparison ORDER BY path").map(comparisonOf);
  }

  pairs(record: string): DecisionPair[] {
    return this.all("SELECT * FROM pair WHERE record = ? ORDER BY older", record).map(pairOf);
  }

  pairsIn(state: DecisionPairState): DecisionPair[] {
    return this.all("SELECT * FROM pair WHERE state = ? ORDER BY record, older", state).map(pairOf);
  }

  /** Writes how far a decision is together with the pairs that step settled. */
  save(comparison: DecisionComparison, pairs: readonly DecisionPair[] = []): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.run(
        "INSERT OR REPLACE INTO comparison VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        comparison.record,
        comparison.path,
        comparison.pickedAt,
        comparison.leftOut,
        comparison.calls,
        comparison.tokens,
        comparison.unmeasuredCalls,
        comparison.failures,
        comparison.reason,
        comparison.retryAt,
        comparison.updatedAt,
        comparison.toldAt,
      );
      for (const pair of pairs)
        this.run(
          "INSERT OR REPLACE INTO pair VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          pair.record,
          pair.older,
          pair.olderHash,
          pair.state,
          pair.olderQuote,
          pair.newQuote,
          pair.why,
          pair.toldAt,
        );
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /** Every decision with no question left to ask; the same condition as `decisionComparisonOpen`. */
  settledRecords(): Set<string> {
    return new Set(
      this.all(
        "SELECT record FROM comparison WHERE picked_at IS NOT NULL AND record NOT IN (SELECT record FROM pair WHERE state IN ('picked', 'differs_once'))",
      ).map((row) => text(row, "record")),
    );
  }

  /** Forgets drafts no merged record states, last asked about before `before`. */
  forgetDrafts(before: string): void {
    this.run(
      "DELETE FROM comparison WHERE updated_at < ? AND record NOT IN (SELECT decision_hash FROM decision_text)",
      before,
    );
    this.run("DELETE FROM pair WHERE record NOT IN (SELECT record FROM comparison)");
  }

  /** Marks a pair as shown once; false when another turn showed it first. */
  tell(record: string, older: string, at: string): boolean {
    const { changes } = this.database
      .prepare("UPDATE pair SET told_at = ? WHERE record = ? AND older = ? AND told_at IS NULL")
      .run(at, record, older);
    return Number(changes) > 0;
  }

  /** The same for a record no pair of which could be asked about. */
  tellRecord(record: string, at: string): boolean {
    const { changes } = this.database
      .prepare("UPDATE comparison SET told_at = ? WHERE record = ? AND told_at IS NULL")
      .run(at, record);
    return Number(changes) > 0;
  }

  /** When an unusable file was replaced by this one, which lost its kept answers; else null. */
  restartedAt(): string | null {
    const [row] = this.all("SELECT max(at) AS at FROM restart");
    return row === undefined ? null : optionalText(row, "at");
  }

  noteRestart(at: string): void {
    this.run("INSERT INTO restart VALUES (?)", at);
  }

  keep(entry: KeptDecisionPair): void {
    this.run(
      "INSERT OR REPLACE INTO kept VALUES (?, ?, ?, ?, ?, ?)",
      entry.older,
      entry.olderQuote,
      entry.newQuote,
      entry.recordPath,
      entry.reason,
      entry.keptAt,
    );
  }

  kept(): KeptDecisionPair[] {
    return this.all("SELECT * FROM kept ORDER BY older, kept_at").map(keptOf);
  }

  /** The decision hash of each merged record, with the bytes it was computed from. */
  decisionHashes(): Map<string, { contentHash: string; decisionHash: string }> {
    return new Map(
      this.all("SELECT * FROM decision_text").map((row) => [
        text(row, "path"),
        { contentHash: text(row, "content_hash"), decisionHash: text(row, "decision_hash") },
      ]),
    );
  }

  /** Asks the pair again against the older record's new text, before a later answer is shown. */
  reopen(pair: DecisionPair, olderHash: string): void {
    this.run(
      "UPDATE pair SET state = 'picked', older_hash = ?, told_at = NULL WHERE record = ? AND older = ?",
      olderHash,
      pair.record,
      pair.older,
    );
  }

  dropDecisionHash(path: string): void {
    this.run("DELETE FROM decision_text WHERE path = ?", path);
  }

  noteDecisionHash(path: string, contentHash: string, decisionHash: string): void {
    this.run(
      "INSERT OR REPLACE INTO decision_text VALUES (?, ?, ?)",
      path,
      contentHash,
      decisionHash,
    );
  }

  /** Calls one lane made on one UTC day. */
  callsOn(day: string, lane: string): number {
    const [row] = this.all("SELECT calls FROM call_day WHERE day = ? AND lane = ?", day, lane);
    return row === undefined ? 0 : integer(row, "calls");
  }

  /** Counts one call; only the current day's rows are kept. */
  noteCall(day: string, lane: string): void {
    this.run("DELETE FROM call_day WHERE day <> ?", day);
    this.run(
      "INSERT INTO call_day VALUES (?, ?, 1) ON CONFLICT(day, lane) DO UPDATE SET calls = calls + 1",
      day,
      lane,
    );
  }
}

function openDatabase(path: string, busyTimeoutMs: number): DatabaseSync {
  closeSync(
    openSync(path, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600),
  );
  chmodSync(path, 0o600);
  const database = openSqliteDatabase(path, { busyTimeoutMs });
  const storedVersion = () =>
    integer(database.prepare("PRAGMA user_version").get() as Row, "user_version");
  try {
    // A turn end only reads, so a store that has its tables is opened without the write lock.
    if (storedVersion() === SCHEMA_VERSION) return database;
    database.exec("BEGIN IMMEDIATE");
    const version = storedVersion();
    if (version === 0) {
      for (const table of tables) database.exec(table);
      database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    } else if (version !== SCHEMA_VERSION)
      throw new DecisionComparisonStoreError(`decision comparison store has version ${version}`);
    database.exec("COMMIT");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * Opens the store of one evidence root. `existing` returns null without creating one. A file that
 * holds no usable database is started again: its comparisons are made again, and an answer an agent
 * gave to keep a pair is lost, so that pair is shown once more. The new store says when that
 * happened. A store of another version is left alone and refused.
 */
export function openDecisionComparisonStore(
  evidenceRoot: string,
  mode: "existing" | "create",
  options: {
    now: Date;
    /** How long a statement waits, without yielding, for another process's lock. */
    lockWaitMs?: number;
  },
): DecisionComparisonStore | null {
  const lockWaitMs = options.lockWaitMs ?? SQLITE_BUSY_TIMEOUT_MS;
  const path = join(evidenceRoot, STATE_PATH);
  if (mode === "existing" && !existsSync(path)) return null;
  mkdirSync(dirname(path), { recursive: true });
  try {
    return new DecisionComparisonStore(openDatabase(path, lockWaitMs));
  } catch (error) {
    if (!isSqliteUnusableFile(error)) throw error;
    for (const suffix of ["", "-journal", "-wal", "-shm"])
      rmSync(`${path}${suffix}`, { force: true });
    const store = new DecisionComparisonStore(openDatabase(path, lockWaitMs));
    store.noteRestart(options.now.toISOString());
    return store;
  }
}
