import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { EventEnvelope } from "@lervo/schemas";
import { isSqliteLockContention, openSqliteDatabase } from "@lervo/sqlite-connection";
import type { EventStore } from "@lervo/storage-contract";

import {
  EXECUTION_EVENT_SOURCE_ADAPTER,
  executionEventSource,
} from "./execution-event-evidence.js";
import type { RepositorySupplementalSource } from "./types.js";

export const EXECUTION_EVIDENCE_WINDOW_PATH =
  ".lervo/state/knowledge/execution-evidence-window.sqlite";

/** The bounds a window was kept within: the most events and the most content bytes. */
export interface ExecutionWindowBounds {
  maximumEvents: number;
  maximumBytes: number;
}

/** The verified event a carried window runs through. */
export interface CarriedWindowHead {
  seq: number;
  eventId: string;
  eventHash: string;
}

/**
 * A carried window: the event it runs through, the bounds it is kept within, and its newest
 * members within the reader's bounds, oldest first. A reader with smaller bounds than the kept
 * window reads only the members it can use (ADR-0834).
 */
export interface CarriedExecutionWindow {
  through: CarriedWindowHead;
  bounds: ExecutionWindowBounds;
  sources: RepositorySupplementalSource[];
}

/**
 * How the carried window changes: `append` adds `insert` after its members and drops the oldest
 * until the window is within its bounds again; `replace` makes `insert` the whole window.
 */
export interface CarriedWindowChange {
  kind: "append" | "replace";
  insert: readonly RepositorySupplementalSource[];
}

interface HeaderRow {
  adapter: string;
  project_id: string;
  through_seq: number;
  through_event_id: string;
  through_hash: string;
  maximum_events: number;
  maximum_bytes: number;
}

interface MemberRow {
  position: number;
  event_id: string;
  type: string;
  content: string;
  content_hash: string;
}

interface TotalsRow {
  oldest_position: number;
  newest_position: number;
  member_count: number;
  member_bytes: number;
}

/** How many members the window holds and their content bytes. */
interface WindowTotals {
  count: number;
  bytes: number;
}

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

/**
 * ADR-0794: one private database beside the anchor holds the window a collection verified, so the
 * next collection extends it with the events appended since instead of reading it again. The
 * header names the event the window runs through; ADR-0813 extends from there even when the
 * anchor moved without it. A change writes only the members that enter and leave. Losing it costs
 * one newest-first read of the window.
 */
function openWindow(root: string): DatabaseSync {
  const path = resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH);
  mkdirSync(resolve(path, ".."), { recursive: true, mode: 0o700 });
  const db = openSqliteDatabase(path, { busyTimeoutMs: 1_000 });
  try {
    chmodSync(path, 0o600);
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS header (
        id INTEGER PRIMARY KEY CHECK (id = 1), adapter TEXT NOT NULL, project_id TEXT NOT NULL,
        through_seq INTEGER NOT NULL, through_event_id TEXT NOT NULL, through_hash TEXT NOT NULL,
        maximum_events INTEGER NOT NULL, maximum_bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS members (
        position INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, type TEXT NOT NULL,
        content TEXT NOT NULL, content_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS window_totals (
        id INTEGER PRIMARY KEY CHECK (id = 1), oldest_position INTEGER NOT NULL,
        newest_position INTEGER NOT NULL, member_count INTEGER NOT NULL,
        member_bytes INTEGER NOT NULL);`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** The source a carried member stands for, shaped as `executionEventSource` shapes it. */
function memberSource(row: MemberRow): RepositorySupplementalSource {
  return {
    path: `@event/${row.event_id}`,
    kind: "execution_event",
    classification: "ordinary",
    content: row.content,
    origin: "execution_event_store",
    unitKind: "event",
    locator: `event:${row.event_id}`,
    title: `${row.type} event`,
    adapter: EXECUTION_EVENT_SOURCE_ADAPTER,
  };
}

/** Whether the store still holds the newest member as it was carried. */
function newestMemberStands(
  events: Pick<EventStore, "get">,
  sources: readonly RepositorySupplementalSource[],
): boolean {
  const newest = sources.at(-1);
  if (newest === undefined) return true;
  const stored = events.get(newest.path.slice("@event/".length));
  if (stored === null) return false;
  const source = executionEventSource(stored);
  return source?.title === newest.title && source.content === newest.content;
}

const headerHead = (header: HeaderRow): CarriedWindowHead => ({
  seq: Number(header.through_seq),
  eventId: header.through_event_id,
  eventHash: header.through_hash,
});

const sameHead = (left: CarriedWindowHead, right: CarriedWindowHead) =>
  left.seq === right.seq && left.eventId === right.eventId && left.eventHash === right.eventHash;

const headerHolds = (
  header: HeaderRow | undefined,
  projectId: string,
  bounds: ExecutionWindowBounds,
): header is HeaderRow =>
  header !== undefined &&
  header.adapter === EXECUTION_EVENT_SOURCE_ADAPTER &&
  header.project_id === projectId &&
  Number(header.maximum_events) >= bounds.maximumEvents &&
  Number(header.maximum_bytes) >= bounds.maximumBytes;

/**
 * ADR-0813: whether the event the window runs through is still the store's event at that
 * sequence, at or before `head`. Each hash covers its predecessor's, so the verified prefix the
 * window extends is then the one this store holds, wherever the anchor stands.
 */
function windowHeadStands(
  events: Pick<EventStore, "get">,
  through: CarriedWindowHead,
  head: EventEnvelope,
): boolean {
  if (!Number.isSafeInteger(through.seq) || through.seq < 1 || through.seq > head.seq) return false;
  const stored = events.get(through.eventId);
  return (
    stored !== null &&
    stored.seq === through.seq &&
    stored.eventHash === through.eventHash &&
    stored.projectId === head.projectId
  );
}

/**
 * The header and, when it holds, the newest members within `bounds`, oldest first, from one
 * snapshot. Read apart, a collection that moves the window between the two reads would pair the
 * header through one head with members through a later head, and the events between them would be
 * appended twice. The members are read newest first and the read stops at the first member that
 * would leave `bounds`, the suffix the collector keeps, so a reader with smaller bounds than the
 * window reads only what it can use.
 */
function readSnapshot(
  db: DatabaseSync,
  projectId: string,
  bounds: ExecutionWindowBounds,
): { header: HeaderRow; members: MemberRow[] } | null {
  db.exec("BEGIN");
  try {
    const header = db.prepare("SELECT * FROM header WHERE id = 1").get() as HeaderRow | undefined;
    if (!headerHolds(header, projectId, bounds)) return null;
    const members: MemberRow[] = [];
    let bytes = 0;
    for (const row of db.prepare("SELECT * FROM members ORDER BY position DESC").iterate()) {
      const member = row as unknown as MemberRow;
      const size = Buffer.byteLength(member.content);
      if (members.length >= bounds.maximumEvents || bytes + size > bounds.maximumBytes) break;
      members.push(member);
      bytes += size;
    }
    return { header, members: members.reverse() };
  } finally {
    db.exec("ROLLBACK");
  }
}

/**
 * The carried window, when the database holds one for this adapter and `head`'s project, within
 * bounds at least `bounds`, through an event the store still holds at or before `head`, whose
 * every member it reads matches its hash and whose newest member the store still holds unchanged.
 * It need not run through the anchor (ADR-0813). It reads only the newest members within `bounds`
 * (ADR-0834). Anything else is null and costs one newest-first read.
 */
export function readCarriedExecutionWindow(input: {
  root: string;
  head: EventEnvelope;
  events: Pick<EventStore, "get">;
  bounds: ExecutionWindowBounds;
}): CarriedExecutionWindow | null {
  let db: DatabaseSync | undefined;
  try {
    db = openWindow(input.root);
    const snapshot = readSnapshot(db, input.head.projectId, input.bounds);
    if (snapshot === null) return null;
    const { header, members } = snapshot;
    const through = headerHead(header);
    if (!windowHeadStands(input.events, through, input.head)) return null;
    // Positions only grow and only the oldest leave, so a held window is one unbroken run.
    const unbroken = members.every(
      (row, index) =>
        index === 0 || Number(row.position) === Number(members[index - 1]!.position) + 1,
    );
    if (!unbroken || !members.every((row) => hashOf(row.content) === row.content_hash)) return null;
    const sources = members.map(memberSource);
    if (!newestMemberStands(input.events, sources)) return null;
    return {
      through,
      bounds: {
        maximumEvents: Number(header.maximum_events),
        maximumBytes: Number(header.maximum_bytes),
      },
      sources,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Records the window through `head`. With `carried`, the change applies only while the database
 * still holds that window through the event it was read through; a collection that raced this one
 * already moved it, and this one writes nothing. A failed write only costs the next collection a
 * read.
 */
export function writeCarriedExecutionWindow(input: {
  root: string;
  head: EventEnvelope;
  bounds: ExecutionWindowBounds;
  change: CarriedWindowChange;
  carried: CarriedExecutionWindow | null;
}): void {
  try {
    applyInTransaction(input);
  } catch (error) {
    // A replacement may discard a database it cannot use; a lock means another writer holds it.
    if (input.carried !== null || isSqliteLockContention(error)) return;
    try {
      for (const suffix of ["", "-wal", "-shm"])
        rmSync(`${resolve(input.root, EXECUTION_EVIDENCE_WINDOW_PATH)}${suffix}`, { force: true });
      applyInTransaction(input);
    } catch {
      // The carried window only saves work.
    }
  }
}

function applyInTransaction(input: Parameters<typeof writeCarriedExecutionWindow>[0]): void {
  const db = openWindow(input.root);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(applyChange(db, input) ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

function applyChange(
  db: DatabaseSync,
  input: Parameters<typeof writeCarriedExecutionWindow>[0],
): boolean {
  const { carried, change, head } = input;
  if (carried !== null) {
    const header = db.prepare("SELECT * FROM header WHERE id = 1").get() as HeaderRow | undefined;
    if (!headerHolds(header, head.projectId, carried.bounds)) return false;
    if (!sameHead(headerHead(header), carried.through)) return false;
  }
  const appending = change.kind === "append" && carried !== null;
  if (!appending) db.exec("DELETE FROM members");
  const totals = appending ? heldTotals(db) : { count: 0, bytes: 0 };
  const insert = db.prepare(
    "INSERT INTO members (event_id, type, content, content_hash) VALUES (?, ?, ?, ?)",
  );
  for (const source of change.insert) {
    insert.run(
      source.path.slice("@event/".length),
      source.title.slice(0, -" event".length),
      source.content,
      hashOf(source.content),
    );
    totals.count += 1;
    totals.bytes += Buffer.byteLength(source.content);
  }
  if (appending) dropOldestBeyond(db, totals, input.bounds);
  db.prepare(
    `INSERT INTO header (id, adapter, project_id, through_seq, through_event_id, through_hash,
       maximum_events, maximum_bytes) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET adapter = excluded.adapter, project_id = excluded.project_id,
       through_seq = excluded.through_seq, through_event_id = excluded.through_event_id,
       through_hash = excluded.through_hash, maximum_events = excluded.maximum_events,
       maximum_bytes = excluded.maximum_bytes`,
  ).run(
    EXECUTION_EVENT_SOURCE_ADAPTER,
    head.projectId,
    head.seq,
    head.eventId,
    head.eventHash,
    input.bounds.maximumEvents,
    input.bounds.maximumBytes,
  );
  recordTotals(db, totals);
  return true;
}

/** The positions of the oldest and the newest member; null for an empty window. */
function memberSpan(db: DatabaseSync): { oldest: number; newest: number } | null {
  const span = db
    .prepare("SELECT min(position) AS oldest, max(position) AS newest FROM members")
    .get() as { oldest: number | null; newest: number | null };
  return span.oldest === null || span.newest === null
    ? null
    : { oldest: Number(span.oldest), newest: Number(span.newest) };
}

/**
 * The window's count and bytes. Totals hold only for the members they were recorded with, named by
 * the oldest and the newest position: positions are never used again and every build drops only
 * the oldest members, so the members are one unbroken run, and any write that changes them moves
 * one end. A build from before ADR-0834 writes members without the totals, also under the same head
 * when its audit walks the whole history again, so totals that name other members are counted
 * again from the members (Bora's review of #1804).
 */
function heldTotals(db: DatabaseSync): WindowTotals {
  const row = db.prepare("SELECT * FROM window_totals WHERE id = 1").get() as TotalsRow | undefined;
  const span = memberSpan(db);
  if (
    row !== undefined &&
    span !== null &&
    Number(row.oldest_position) === span.oldest &&
    Number(row.newest_position) === span.newest
  )
    return { count: Number(row.member_count), bytes: Number(row.member_bytes) };
  const counted = db
    .prepare(
      "SELECT count(*) AS count, coalesce(sum(length(CAST(content AS BLOB))), 0) AS bytes FROM members",
    )
    .get() as { count: number; bytes: number };
  return { count: Number(counted.count), bytes: Number(counted.bytes) };
}

/** Records the totals with the members they count; an empty window records none. */
function recordTotals(db: DatabaseSync, totals: WindowTotals): void {
  const span = memberSpan(db);
  if (span === null) {
    db.exec("DELETE FROM window_totals");
    return;
  }
  db.prepare(
    `INSERT INTO window_totals (id, oldest_position, newest_position, member_count, member_bytes)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET oldest_position = excluded.oldest_position,
       newest_position = excluded.newest_position, member_count = excluded.member_count,
       member_bytes = excluded.member_bytes`,
  ).run(span.oldest, span.newest, totals.count, totals.bytes);
}

/**
 * Drops the oldest members until the window is within `bounds`, reading only the members it
 * drops. What stays is the longest suffix within both bounds, as the collector keeps.
 */
function dropOldestBeyond(
  db: DatabaseSync,
  totals: WindowTotals,
  bounds: ExecutionWindowBounds,
): void {
  const within = () => totals.count <= bounds.maximumEvents && totals.bytes <= bounds.maximumBytes;
  if (within()) return;
  let last: number | undefined;
  for (const row of db
    .prepare(
      "SELECT position, length(CAST(content AS BLOB)) AS bytes FROM members ORDER BY position",
    )
    .iterate()) {
    const { position, bytes } = row as { position: number; bytes: number };
    totals.count -= 1;
    totals.bytes -= Number(bytes);
    last = Number(position);
    if (within()) break;
  }
  if (last !== undefined) db.prepare("DELETE FROM members WHERE position <= ?").run(last);
}
