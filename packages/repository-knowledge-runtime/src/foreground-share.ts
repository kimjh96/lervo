import type { DatabaseSync } from "node:sqlite";

import { sqliteRow } from "./sqlite-row.js";

/**
 * ADR-0675: while a foreground turn runs, consecutive share grants are at least this far apart,
 * so at most four an hour, and only when no other background call is in flight. Admission checks
 * it when asked; nothing waits on it as a timer.
 */
export const FOREGROUND_SHARE_SPACING_MS = 15 * 60_000;

/**
 * ADR-0675: a background provider call was not started because a foreground turn runs and the
 * foreground share is spent or in use. Nothing was spent; it never affects owner eligibility.
 */
export const KNOWLEDGE_FOREGROUND_YIELD = "knowledge_foreground_yield";

/**
 * How the host admitted a background provider call: `idle` when no foreground turn ran, under the
 * two-call limit; `foreground_share` when one ran, as the single call its share allows; and
 * `owner_rule_placement` when one ran and the call places the scope of an owner rule text an
 * applied statement marked, or the enforcement profile of a text no derivation has run on,
 * outside the share's spacing but one call at a time (ADR-0733, ADR-0769); and
 * `owner_rule_turn_rejudge` when one ran and the call judges a turn its `Stop` left unchecked,
 * on the same terms (ADR-0745); and `owner_rule_cross_check` when one ran and the call
 * cross-checks the owner rule an owner-turn assessment planned, on the same terms (ADR-0755); and
 * `owner_turn_assessment` when one ran and the call assesses a queued owner turn, on the same
 * terms, bounded by capture's own budgets (ADR-0785).
 */
export type KnowledgeProviderAdmissionMode =
  | "idle"
  | "foreground_share"
  | "owner_rule_placement"
  | "owner_rule_turn_rejudge"
  | "owner_rule_cross_check"
  | "owner_turn_assessment";

/** Purposes a running turn admits outside the share's spacing, one call at a time. */
export const OUTSIDE_SHARE_PURPOSES = [
  "owner_rule_placement",
  "owner_rule_turn_rejudge",
  "owner_rule_cross_check",
  "owner_turn_assessment",
] as const;

export type OutsideSharePurpose = (typeof OUTSIDE_SHARE_PURPOSES)[number];

export function isOutsideSharePurpose(purpose: string | undefined): purpose is OutsideSharePurpose {
  return (OUTSIDE_SHARE_PURPOSES as readonly string[]).includes(purpose ?? "");
}

/** The calls that may place one owner rule text outside the share: a proposal and its check. */
export const OWNER_RULE_PLACEMENT_CALLS = 2;

/** One row: the host's latest share grant. Older grants never matter, so nothing accumulates. */
export function createForegroundShareTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS foreground_share (
    slot INTEGER PRIMARY KEY CHECK (slot = 1), granted_at INTEGER NOT NULL, repository_hash TEXT NOT NULL
  )`);
}

/** The latest share grant, or null when none exists or an older store has no share table. */
export function latestForegroundShareGrant(db: DatabaseSync): number | null {
  const table = sqliteRow(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='foreground_share'")
      .get(),
  );
  if (table === undefined) return null;
  const row = sqliteRow(db.prepare("SELECT granted_at FROM foreground_share WHERE slot=1").get());
  return typeof row?.granted_at === "number" ? row.granted_at : null;
}

/**
 * When the share next admits a call: null when it admits one now. A grant dated more than one
 * interval ahead only follows a clock step back, so it is ignored instead of starving the share.
 */
export function foregroundShareNextAt(latestGrant: number | null, now: number): number | null {
  if (latestGrant === null || latestGrant > now + FOREGROUND_SHARE_SPACING_MS) return null;
  const next = latestGrant + FOREGROUND_SHARE_SPACING_MS;
  return next <= now ? null : next;
}

export function recordForegroundShareGrant(
  db: DatabaseSync,
  repositoryHash: string,
  now: number,
): void {
  db.prepare(
    "INSERT INTO foreground_share(slot,granted_at,repository_hash) VALUES(1,?,?) ON CONFLICT(slot) DO UPDATE SET granted_at=excluded.granted_at,repository_hash=excluded.repository_hash",
  ).run(now, repositoryHash);
}

/**
 * Whether host admission would hold a background call now: the provider is paused, the host is
 * full, or a foreground turn runs and its share is spent or another call is in flight. Stage
 * dependencies and change review ask this before they try, so they wait instead of failing again.
 */
export function providerAdmissionHolds(
  state: { paused: boolean; activeCalls: number; foregroundShareNextAt: string | null },
  liveWorkPending: boolean,
): boolean {
  if (state.paused || state.activeCalls >= 2) return true;
  return liveWorkPending && (state.activeCalls >= 1 || state.foregroundShareNextAt !== null);
}
