import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EventEnvelope } from "@lervo/schemas";
import { isSqliteLockContention, iterateStatement } from "@lervo/sqlite-connection";
import type { EventStore } from "@lervo/storage-contract";

import {
  EXECUTION_EVENT_SOURCE_ADAPTER,
  executionEventSource,
} from "./execution-event-evidence.js";
import { discardWindow, openWindow, windowMissed } from "./execution-evidence-window-file.js";
import { dropOldestBeyond, heldTotals, recordTotals } from "./execution-window-totals.js";
import type { RepositorySupplementalSource } from "./types.js";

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
 * Which members of a carried window a read takes: all within the reader's bounds, or the newest
 * alone, which shows that the store still holds the window's end (ADR-1199).
 */
export type CarriedMembersRead = "within_bounds" | "newest_only";

/**
 * How the carried window changes: `append` adds `insert` after its members and drops the oldest
 * until the window is within its bounds again; `replace` makes `insert` the whole window.
 */
export interface CarriedWindowChange {
  kind: "append" | "replace";
  insert: readonly RepositorySupplementalSource[];
}

/** The one row of `header`: what the window holds. */
export interface HeaderRow {
  adapter: string;
  project_id: string;
  through_seq: number;
  through_event_id: string;
  through_hash: string;
  maximum_events: number;
  maximum_bytes: number;
}

/** A row of `members`: one execution event of the window. */
export interface MemberRow {
  position: number;
  event_id: string;
  type: string;
  content: string;
  content_hash: string;
}

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** Whether a member still reads as it was written. */
export const memberStands = (row: Pick<MemberRow, "content" | "content_hash">) =>
  hashOf(row.content) === row.content_hash;

/** The source a carried member stands for, shaped as `executionEventSource` shapes it. */
export function memberSource(row: MemberRow): RepositorySupplementalSource {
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

/** Whether a header names this project's window, kept within bounds at least `bounds`. */
export const headerHolds = (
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
export function windowHeadStands(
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
  read: CarriedMembersRead,
): { header: HeaderRow; members: MemberRow[] } | null {
  db.exec("BEGIN");
  try {
    const header = db.prepare("SELECT * FROM header WHERE id = 1").get() as HeaderRow | undefined;
    if (!headerHolds(header, projectId, bounds)) return null;
    const members: MemberRow[] = [];
    let bytes = 0;
    for (const row of iterateStatement(
      db.prepare("SELECT * FROM members ORDER BY position DESC"),
    )) {
      const member = row as unknown as MemberRow;
      if (read === "newest_only") return { header, members: [member] };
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
 * (ADR-0834). Any other window, and a failure `windowMissed` names, is null and costs one
 * newest-first read; every other failure throws.
 */
export function readCarriedExecutionWindow(input: {
  root: string;
  head: EventEnvelope;
  events: Pick<EventStore, "get">;
  bounds: ExecutionWindowBounds;
  read: CarriedMembersRead;
}): CarriedExecutionWindow | null {
  let db: DatabaseSync | undefined;
  try {
    db = openWindow(input.root);
    const snapshot = readSnapshot(db, input.head.projectId, input.bounds, input.read);
    if (snapshot === null) return null;
    const { header, members } = snapshot;
    const through = headerHead(header);
    if (!windowHeadStands(input.events, through, input.head)) return null;
    // Positions only grow and only the oldest leave, so a held window is one unbroken run.
    const unbroken = members.every(
      (row, index) =>
        index === 0 || Number(row.position) === Number(members[index - 1]!.position) + 1,
    );
    if (!unbroken || !members.every(memberStands)) return null;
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
  } catch (error) {
    if (windowMissed(error)) return null;
    throw error;
  } finally {
    db?.close();
  }
}

/**
 * Records the window through `head`. With `carried`, the change applies only while the database
 * still holds that window through the event it was read through; a collection that raced this one
 * already moved it, and this one writes nothing. A write that `windowMissed` stops only costs the
 * next collection a read: a held lock means another writer records the window, and a replacement
 * discards a file that holds no usable database and writes it again. Every other failure, the
 * replacement's own write included, throws.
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
    if (!windowMissed(error)) throw error;
    // An append needs the window it extends; the next read finds the file unusable and replaces it.
    if (input.carried !== null || isSqliteLockContention(error)) return;
    discardWindow(input.root);
    try {
      applyInTransaction(input);
    } catch (retried) {
      if (!isSqliteLockContention(retried)) throw retried;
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
