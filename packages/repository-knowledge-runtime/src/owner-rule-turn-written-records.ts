// ADR-0877: the work records an agent wrote in a stretch of its turn, whole, for that stretch's
// judgment. The command that wrote a record is cut among the turn's actions and is never parsed for
// it: the work ledger says what was written, by whom, and when, and the transcript's own times say
// which stretch that was and where in it.
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  changedSince,
  sameParty,
  type OwnerRuleTurnWrittenRecord,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
} from "@lervo/repository-knowledge";

import { findLineBefore } from "./owner-rule-turn-evidence.js";
import { readWorkLedgerWithin } from "./work-ledger-read.js";

/** How long a judgment's read of the work ledger may take, page by page. */
const WRITTEN_RECORDS_READ_MS = 5_000;
/** How near another assignment was made to be shown beside one: work is split in one go (ADR-0883). */
const OTHER_ASSIGNMENTS_MS = 10 * 60 * 1000;

/** What a record that gives another agent work adds to its words (ADR-0883). */
export interface WrittenAssignment {
  readonly itemId: string;
  readonly createdAt: string;
  /** Titles of the writer's other assignments made shortly before or after it, oldest first. */
  readonly others: readonly string[];
}

/** A written record with where in the transcript it was written: the line it came after. */
export interface TurnWrittenRecord extends OwnerRuleTurnWrittenRecord {
  readonly at: number;
  /** Present when the record gives work to another agent. */
  readonly assignment?: WrittenAssignment;
}

/** A written record with when the ledger says it was made. */
export interface WrittenWorkRecord extends OwnerRuleTurnWrittenRecord {
  readonly createdAt: string;
  readonly assignment?: WrittenAssignment;
}

/** The time a stretch covers, in milliseconds: after `since`, up to and including `until`. */
export interface WrittenRecordsSpan {
  readonly since: number;
  readonly until: number;
}

/** Whether a record gives work to an agent other than the one that made it. */
const givesOut = (worker: WorkParty, writer: WorkParty): boolean =>
  worker.kind === "agent" && writer.kind === "agent" && worker.agentId !== writer.agentId;

/**
 * The records `writer` made within `span`, oldest first, in an order later changes never move:
 * who made a record stays its writer when its requester changes. One Lervo made in the agent's
 * name is left out: its words are not the agent's.
 */
export function workRecordsWritten(
  ledger: Pick<WorkLedger, "records" | "changedAt" | "writtenBy">,
  writer: WorkAgent,
  span: WrittenRecordsSpan,
): WrittenWorkRecord[] {
  // A record's last change is never before it was made, so none made in the span is missed here.
  // Those made shortly before and after it are read too, to be shown beside an assignment in it.
  const near = span.since - OTHER_ASSIGNMENTS_MS;
  const made = changedSince(ledger, new Date(near).toISOString())
    .flatMap(([itemId]) => {
      const record = ledger.records.get(itemId);
      const by = ledger.writtenBy.get(itemId);
      if (record === undefined || by === undefined || !sameParty(by, writer)) return [];
      const at = Date.parse(record.createdAt);
      return at > near && at <= span.until + OTHER_ASSIGNMENTS_MS ? [record] : [];
    })
    .sort(
      (left, right) =>
        Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
        (left.itemId < right.itemId ? -1 : 1),
    );
  const given = made.filter(({ worker }) => givesOut(worker, writer));
  const assignmentOf = ({ itemId, createdAt }: (typeof made)[number]): WrittenAssignment => ({
    itemId,
    createdAt,
    others: given
      .filter(
        (other) =>
          other.itemId !== itemId &&
          Math.abs(Date.parse(other.createdAt) - Date.parse(createdAt)) <= OTHER_ASSIGNMENTS_MS,
      )
      .map(({ title }) => title),
  });
  return made
    .filter(({ createdAt }) => {
      const at = Date.parse(createdAt);
      return at > span.since && at <= span.until;
    })
    .map((record) => ({
      title: record.title,
      doneWhen: record.doneWhen,
      createdAt: record.createdAt,
      ...(given.includes(record) ? { assignment: assignmentOf(record) } : {}),
    }));
}

type WrittenRecordsStorage = Pick<ProjectStorage, "events" | "writableEventSchemaVersion"> &
  Partial<Pick<ProjectStorage, "paths">>;

/** The store's work ledger, null where it keeps no work records yet; one not read whole throws. */
async function writtenLedger(storage: WrittenRecordsStorage): Promise<WorkLedger | null> {
  if ((storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion) return null;
  const ledger = await readWorkLedgerWithin(storage, performance.now() + WRITTEN_RECORDS_READ_MS);
  if (ledger === null) throw new Error("The work ledger was not read to its end in time.");
  return ledger;
}

/**
 * `workRecordsWritten` from this store; none where the repository keeps no work records yet. A store
 * that cannot be read, or not to its end in time, throws: no record read is not no record written.
 */
export async function agentWrittenRecords(
  storage: WrittenRecordsStorage,
  writer: WorkAgent,
  span: WrittenRecordsSpan,
): Promise<WrittenWorkRecord[]> {
  const ledger = await writtenLedger(storage);
  return ledger === null ? [] : workRecordsWritten(ledger, writer, span);
}

/** The items by which any agent gave another one work at or after `since` (ADR-0883). */
export function assignmentsGivenOut(
  ledger: Pick<WorkLedger, "records" | "changedAt" | "writtenBy">,
  since: Date,
): string[] {
  // A record's last change is never before it was made, so none made since is missed here.
  const near = new Date(since.getTime() - 1).toISOString();
  return changedSince(ledger, near).flatMap(([itemId]) => {
    const record = ledger.records.get(itemId);
    const by = ledger.writtenBy.get(itemId);
    return record !== undefined &&
      by !== undefined &&
      Date.parse(record.createdAt) >= since.getTime() &&
      givesOut(record.worker, by)
      ? [itemId]
      : [];
  });
}

/** `assignmentsGivenOut` from this store, read as `agentWrittenRecords` reads it. */
export async function storedAssignmentsGivenOut(
  storage: WrittenRecordsStorage,
  since: Date,
): Promise<string[]> {
  const ledger = await writtenLedger(storage);
  return ledger === null ? [] : assignmentsGivenOut(ledger, since);
}

/** The time of the first of `lines` that says one. */
function firstTime(
  lines: readonly string[],
  timeOf: (line: string) => number | null,
): number | null {
  for (const line of lines) {
    const time = timeOf(line);
    if (time !== null) return time;
  }
  return null;
}

/** Answers for a line written no later than `made`. */
const madeAfter = (timeOf: (line: string) => number | null, made: number) => (line: string) => {
  const time = timeOf(line);
  return time !== null && time <= made ? time : null;
};

/**
 * The records written while these `lines` of the transcript at `path` were recorded, each with its
 * place. They cover the time after the last line before them, up to their own last line, so
 * stretches that follow each other share no record and leave none out. `from` is where the stretch
 * starts: one read only in part covers the records of its unread start too. None when no line was
 * read or the adapter reads no line's time; a transcript that cannot be read rejects.
 */
export async function turnWrittenRecords(input: {
  reading: KnowledgeDeliveryReading;
  path: string;
  from: number;
  lines: readonly string[];
  starts: readonly number[];
  read(span: WrittenRecordsSpan): Promise<WrittenWorkRecord[]>;
}): Promise<TurnWrittenRecord[]> {
  const { reading, lines, starts } = input;
  const start = starts[0];
  if (reading.lineTime === undefined || start === undefined) return [];
  const timeOf = (line: string) => reading.lineTime!(line);
  const first = firstTime(lines, timeOf);
  const until = firstTime(lines.toReversed(), timeOf);
  if (first === null || until === null) return [];
  const before = await findLineBefore(input.path, input.from, timeOf);
  const written = await input.read({ since: before?.value ?? first, until });
  if (written.length === 0) return [];
  // Only a stretch in which something was written pays for reading every line's time.
  const times = lines.flatMap((line, at) => {
    const time = timeOf(line);
    return time === null ? [] : [{ time, start: starts[at]! }];
  });
  const placed: TurnWrittenRecord[] = [];
  for (const { title, doneWhen, createdAt, assignment } of written) {
    const made = Date.parse(createdAt);
    const after = times.findLast(({ time }) => time <= made)?.start;
    // Made before the lines read: the line it came after is looked for where they start.
    const place =
      after ?? (await findLineBefore(input.path, start, madeAfter(timeOf, made)))?.offset;
    placed.push({
      title,
      doneWhen,
      at: place ?? start,
      ...(assignment === undefined ? {} : { assignment }),
    });
  }
  return placed;
}
