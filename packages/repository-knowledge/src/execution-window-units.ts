// The units of the carried execution window's members (ADR-1199), kept beside them so a citation
// is answered without loading the window or making its units again.
import type { DatabaseSync } from "node:sqlite";

import type { EventEnvelope } from "@lervo/schemas";
import { iterateStatement } from "@lervo/sqlite-connection";

import { evidenceUnitDerivation, evidenceUnitOf } from "./evidence-unit.js";
import { executionPageStarts } from "./execution-event-pages.js";
import {
  type HeaderRow,
  type MemberRow,
  headerHolds,
  memberSource,
  memberStands,
} from "./execution-evidence-window.js";
import { inWindow, openWindow, windowMissed } from "./execution-evidence-window-file.js";
import { memberSpan } from "./execution-window-totals.js";
import type { RunBounds } from "./newest-run.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { supplementalSourceMalformed } from "./supplemental-evidence-source.js";

interface UnitRow {
  position: number;
  unit_id: string;
  unit_version_id: string;
  /** The content bytes of every member indexed before this one. */
  bytes_before: number;
  bytes: number;
}

/** What the window holds of an ask, or why the window must be collected whole to answer it. */
type WindowAnswer = CitedUnits | "window_does_not_hold";

/**
 * Gives every member its unit row and drops the rows of members that left. Positions are never
 * used again and only the oldest leave, so the rows to make are those after the newest one kept.
 * False when a member no longer reads as written, breaks the evidence contract, or is missing.
 */
function indexMembers(db: DatabaseSync, projectId: string, oldest: number): boolean {
  const derivation = evidenceUnitDerivation(projectId);
  const kept = db.prepare("SELECT derivation FROM member_units_header WHERE id = 1").get() as
    { derivation: string } | undefined;
  if (kept?.derivation !== derivation) {
    db.exec("DELETE FROM member_units");
    db.prepare(
      `INSERT INTO member_units_header (id, derivation) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET derivation = excluded.derivation`,
    ).run(derivation);
  }
  db.prepare("DELETE FROM member_units WHERE position < ?").run(oldest);
  const last = db.prepare("SELECT * FROM member_units ORDER BY position DESC LIMIT 1").get() as
    UnitRow | undefined;
  let position = last === undefined ? oldest - 1 : Number(last.position);
  let before = last === undefined ? 0 : Number(last.bytes_before) + Number(last.bytes);
  const insert = db.prepare(
    `INSERT INTO member_units (position, unit_id, unit_version_id, bytes_before, bytes)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const row of iterateStatement(
    db.prepare("SELECT * FROM members WHERE position > ? ORDER BY position"),
    position,
  )) {
    const member = row as MemberRow;
    const source = memberSource(member);
    if (
      Number(member.position) !== position + 1 ||
      !memberStands(member) ||
      supplementalSourceMalformed(source)
    )
      return false;
    position += 1;
    const unit = evidenceUnitOf(projectId, source);
    const bytes = Buffer.byteLength(member.content);
    insert.run(position, unit.unitId, unit.unitVersionId, before, bytes);
    before += bytes;
  }
  return true;
}

/** `newestRunStart` over the indexed members, found in the index instead of walked. */
function indexedRunStart(db: DatabaseSync, oldest: number, end: number, bounds: RunBounds): number {
  const last = db.prepare("SELECT * FROM member_units WHERE position = ?").get(end) as UnitRow;
  const room = Number(last.bytes_before) + Number(last.bytes) - bounds.maximumBytes;
  const fits = db
    .prepare(
      "SELECT position FROM member_units WHERE bytes_before >= ? ORDER BY bytes_before LIMIT 1",
    )
    .get(room) as { position: number } | undefined;
  const byBytes = fits === undefined ? end + 1 : Number(fits.position);
  return Math.max(oldest, byBytes, end + 1 - bounds.maximumEvents);
}

/** The oldest member on the pages a collection within `bounds` returns; null when it returns none. */
function oldestReturned(
  db: DatabaseSync,
  span: { oldest: number; newest: number },
  bounds: RunBounds,
): number | null {
  const oldest = indexedRunStart(db, span.oldest, span.newest, bounds);
  const starts = executionPageStarts({ oldest, newest: span.newest }, (end, page) =>
    indexedRunStart(db, oldest, end, page),
  );
  return starts.at(-1) ?? null;
}

/**
 * Of what is asked, what the members from `from` hold. Each member a hit names is read and its
 * unit made again, so an answer rests on content that stands; false when one does not.
 */
function heldFrom(
  db: DatabaseSync,
  projectId: string,
  from: number,
  asked: CitedUnits,
): CitedUnits | false {
  const held: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
  const memberAt = db.prepare("SELECT * FROM members WHERE position = ?");
  const hit = (column: "unit_id" | "unit_version_id", id: string): boolean | "altered" => {
    const row = db
      .prepare(`SELECT position FROM member_units WHERE ${column} = ? AND position >= ? LIMIT 1`)
      .get(id, from) as { position: number } | undefined;
    if (row === undefined) return false;
    const member = memberAt.get(row.position) as MemberRow | undefined;
    if (member === undefined || !memberStands(member)) return "altered";
    const unit = evidenceUnitOf(projectId, memberSource(member));
    return (column === "unit_id" ? unit.unitId : unit.unitVersionId) === id || "altered";
  };
  for (const [column, ids, into] of [
    ["unit_version_id", asked.versionIds, held.versionIds],
    ["unit_id", asked.unitIds, held.unitIds],
  ] as const)
    for (const id of ids) {
      const found = hit(column, id);
      if (found === "altered") return false;
      if (found) into.add(id);
    }
  return held;
}

/**
 * Of what is asked, the units of the events that a page collection within `bounds` returns from the
 * carried window, which the caller has just brought through `head`. The unit rows are brought up
 * to date first, so the cost is that of the members that came since the last ask. A window that
 * does not run through `head` within `bounds`, tables that another build has made its own, a member
 * or row that is not as it was written, or a lock another connection keeps answers `window_does_not_hold`, and a whole collection answers.
 * Rows that do not fit their members are dropped. Other failures throw.
 */
export function heldByCarriedWindow(input: {
  root: string;
  projectId: string;
  /** The event the answer is asked through. */
  head: EventEnvelope;
  bounds: RunBounds;
  asked: CitedUnits;
}): WindowAnswer {
  let db: DatabaseSync | undefined;
  try {
    db = openWindow(input.root);
    const opened = db;
    const answer = inWindow(opened, "write", () => heldInTransaction(opened, input));
    return answer === "reshaped" ? "window_does_not_hold" : answer;
  } catch (error) {
    if (windowMissed(error)) return "window_does_not_hold";
    throw error;
  } finally {
    db?.close();
  }
}

function heldInTransaction(
  db: DatabaseSync,
  input: Parameters<typeof heldByCarriedWindow>[0],
): WindowAnswer {
  const header = db.prepare("SELECT * FROM header WHERE id = 1").get() as HeaderRow | undefined;
  if (
    !headerHolds(header, input.head.projectId, input.bounds) ||
    header.through_hash !== input.head.eventHash
  )
    return "window_does_not_hold";
  const span = memberSpan(db);
  const nothing: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
  if (span === null) return nothing;
  const indexed = indexMembers(db, input.projectId, span.oldest);
  const from = indexed ? oldestReturned(db, span, input.bounds) : null;
  if (indexed && from === null) return nothing;
  const held = from !== null && heldFrom(db, input.projectId, from, input.asked);
  if (held !== false) return held;
  db.exec("DELETE FROM member_units");
  return "window_does_not_hold";
}
