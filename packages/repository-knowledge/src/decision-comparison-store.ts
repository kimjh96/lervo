import type { DatabaseSync } from "node:sqlite";

import { isSqliteUnusableFile } from "@lervo/sqlite-connection";

import {
  openDecisionComparisonDatabase,
  restartDecisionComparisonDatabase,
  type DecisionComparisonOpening,
} from "./decision-comparison-database.js";
import {
  comparisonOf,
  keptOf,
  pairOf,
  requestOf,
  type DecisionComparison,
  type DecisionComparisonRequest,
  type DecisionPair,
  type DecisionPairState,
  type KeptDecisionPair,
  type MergedDocumentText,
} from "./decision-comparison-rows.js";
import { integer, optionalText, text, type Row } from "./relation-web-store-rows.js";

// ADR-0930: what was asked, answered, and settled about new decision records. It holds the two
// quoted statements and the reason of each pair, never a whole record. Hooks write requests while
// the worker writes answers, so every change is one statement or one transaction.

export { DecisionComparisonRestartError } from "./decision-comparison-database.js";
export type {
  DecisionComparison,
  DecisionComparisonRequest,
  DecisionPair,
  DecisionPairState,
  KeptDecisionPair,
  MergedDocumentText,
} from "./decision-comparison-rows.js";

/** Made with its first row, so that a store another version of Lervo created takes one too. */
const UNLISTED_TABLE =
  "CREATE TABLE IF NOT EXISTS unlisted(checkout TEXT PRIMARY KEY, head TEXT NOT NULL)";

export class DecisionComparisonStore {
  private open = true;

  /** `restart` replaces the file once a statement found that it is damaged. */
  constructor(
    private readonly database: DatabaseSync,
    private readonly restart: () => void,
  ) {}

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.database.close();
  }

  /**
   * Runs one statement. One that finds the file damaged still fails, because an empty new store
   * would read as "nothing differs"; the file is started again for the next store opened, and this
   * one takes no more statements, which would reach the replaced file and be lost. A file that
   * could not be started again fails with that reason, and the next store that meets it tries again.
   */
  private statement<Result>(use: () => Result): Result {
    try {
      return use();
    } catch (error) {
      if (this.open && isSqliteUnusableFile(error)) {
        this.close();
        this.restart();
      }
      throw error;
    }
  }

  private all(sql: string, ...values: (string | number | null)[]): Row[] {
    return this.statement(() => this.database.prepare(sql).all(...values) as Row[]);
  }

  /** Returns how many rows the statement changed. */
  private run(sql: string, ...values: (string | number | null)[]): number {
    return this.statement(() => Number(this.database.prepare(sql).run(...values).changes));
  }

  private transaction<Result>(use: () => Result): Result {
    this.statement(() => this.database.exec("BEGIN IMMEDIATE"));
    try {
      const result = use();
      this.statement(() => this.database.exec("COMMIT"));
      return result;
    } catch (error) {
      // Closing a damaged file already ended its transaction.
      if (this.open) this.database.exec("ROLLBACK");
      throw error;
    }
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
    this.transaction(() => {
      this.run(
        "INSERT OR REPLACE INTO comparison VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        comparison.pickedBase,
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
    });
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
      "DELETE FROM comparison WHERE updated_at < ? AND record NOT IN (SELECT decision_hash FROM decision_text WHERE decision_hash IS NOT NULL)",
      before,
    );
    this.run("DELETE FROM pair WHERE record NOT IN (SELECT record FROM comparison)");
  }

  /** Marks a pair as shown once; false when another turn showed it first. */
  tell(record: string, older: string, at: string): boolean {
    const sql = "UPDATE pair SET told_at = ? WHERE record = ? AND older = ? AND told_at IS NULL";
    return this.run(sql, at, record, older) > 0;
  }

  /** The same for a record no pair of which could be asked about. */
  tellRecord(record: string, at: string): boolean {
    const sql = "UPDATE comparison SET told_at = ? WHERE record = ? AND told_at IS NULL";
    return this.run(sql, at, record) > 0;
  }

  /** When an unusable file was replaced by this one, which lost what it held; else null. */
  restartedAt(): string | null {
    const [row] = this.all("SELECT max(at) AS at FROM restart");
    return row === undefined ? null : optionalText(row, "at");
  }

  /**
   * Asks again for the records a checkout holds, once after a restart, and returns how many of them
   * the restart lost: all but `firstAsked`, the paths no commit had asked about before it. A request
   * made since the restart stays as it is.
   */
  restore(
    checkout: string,
    entries: readonly DecisionComparisonRequest[],
    firstAsked: ReadonlySet<string> = new Set(),
  ): number {
    return this.transaction(() => {
      const before = this.lostRequests(checkout);
      if (before !== null) return before;
      const insert =
        "INSERT INTO request VALUES (?, ?, ?, ?) ON CONFLICT(checkout, path) DO NOTHING";
      for (const { path, blob, requestedAt } of entries)
        this.run(insert, checkout, path, blob, requestedAt);
      const lost = entries.filter(({ path }) => !firstAsked.has(path)).length;
      this.run("INSERT INTO restored VALUES (?, ?, NULL)", checkout, lost);
      return lost;
    });
  }

  /**
   * Notes where a checkout stood when, after a restart, a commit asked about its own records without
   * knowing the earlier ones. The first such commit stays: what it had not reached was never lost.
   */
  noteUnlisted(checkout: string, head: string): void {
    this.transaction(() => {
      this.run(UNLISTED_TABLE);
      this.run(
        "INSERT INTO unlisted VALUES (?, ?) ON CONFLICT(checkout) DO NOTHING",
        checkout,
        head,
      );
    });
  }

  /** The commit `noteUnlisted` kept for a checkout; null when every commit listed its records. */
  unlistedHead(checkout: string): string | null {
    if (this.all("SELECT 1 FROM sqlite_schema WHERE name = 'unlisted'").length === 0) return null;
    const [row] = this.all("SELECT head FROM unlisted WHERE checkout = ?", checkout);
    return row === undefined ? null : optionalText(row, "head");
  }

  /** How many requests of a checkout the restart lost; null while they are not restored. */
  lostRequests(checkout: string): number | null {
    const [row] = this.all("SELECT lost FROM restored WHERE checkout = ?", checkout);
    return row === undefined ? null : integer(row, "lost");
  }

  /** Marks a checkout's loss as named at a `Stop`; false when it lost nothing or was told before. */
  tellRestart(checkout: string, at: string): boolean {
    const sql =
      "UPDATE restored SET told_at = ? WHERE checkout = ? AND lost > 0 AND told_at IS NULL";
    return this.run(sql, at, checkout) > 0;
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
      this.all("SELECT * FROM decision_text WHERE decision_hash IS NOT NULL").map((row) => [
        text(row, "path"),
        { contentHash: text(row, "content_hash"), decisionHash: text(row, "decision_hash") },
      ]),
    );
  }

  /** Every document of the default branch as it was last read. */
  mergedTexts(): Map<string, MergedDocumentText> {
    return new Map(
      this.all("SELECT * FROM decision_text").map((row) => [
        text(row, "path"),
        {
          path: text(row, "path"),
          blob: text(row, "blob"),
          contentHash: text(row, "content_hash"),
          decisionHash: optionalText(row, "decision_hash"),
        },
      ]),
    );
  }

  replaceMergedTexts(changed: readonly MergedDocumentText[], gone: readonly string[]): void {
    this.transaction(() => {
      for (const path of gone) this.run("DELETE FROM decision_text WHERE path = ?", path);
      for (const { path, blob, contentHash, decisionHash } of changed)
        this.run(
          "INSERT OR REPLACE INTO decision_text VALUES (?, ?, ?, ?)",
          path,
          blob,
          contentHash,
          decisionHash,
        );
    });
  }

  /** Every answered pair whose older record's merged decision changed since, with its new hash. */
  changedPairs(): { pair: DecisionPair; olderHash: string }[] {
    return this.all(
      "SELECT pair.*, decision_text.decision_hash AS current FROM pair JOIN decision_text ON decision_text.path = pair.older WHERE pair.state <> 'picked' AND decision_text.decision_hash IS NOT NULL AND pair.older_hash <> decision_text.decision_hash ORDER BY pair.record, pair.older",
    ).map((row) => ({ pair: pairOf(row), olderHash: text(row, "current") }));
  }

  /** Decisions picked as drafts that the default branch holds now. */
  mergedDrafts(): DecisionComparison[] {
    return this.all(
      "SELECT * FROM comparison WHERE picked_base IS NOT NULL AND picked_at IS NOT NULL AND record IN (SELECT decision_hash FROM decision_text WHERE decision_hash IS NOT NULL) ORDER BY path",
    ).map(comparisonOf);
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

/** Opens the store of one evidence root; `existing` returns null without creating one. */
export function openDecisionComparisonStore(
  evidenceRoot: string,
  mode: "existing" | "create",
  options: DecisionComparisonOpening,
): DecisionComparisonStore | null {
  const database = openDecisionComparisonDatabase(evidenceRoot, mode, options);
  if (database === null) return null;
  return new DecisionComparisonStore(database, () =>
    restartDecisionComparisonDatabase(evidenceRoot, options),
  );
}
