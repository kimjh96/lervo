import type { EventEnvelope } from "@lervo/schemas";
import { visitEventSnapshot, type EventStore } from "@lervo/storage-contract";

import {
  anchorAt,
  readExecutionEvidenceAnchor,
  usableExecutionEvidenceAnchor,
  writeExecutionEvidenceAnchor,
} from "./execution-evidence-anchor.js";
import {
  EXECUTION_EVENT_TYPES,
  executionEventSource,
  executionEvidenceFailure,
} from "./execution-event-evidence.js";
import { ExecutionEventWindow } from "./execution-event-window.js";
import {
  type CarriedExecutionWindow,
  type CarriedMembersRead,
  type CarriedWindowChange,
  type ExecutionWindowBounds,
  readCarriedExecutionWindow,
  writeCarriedExecutionWindow,
} from "./execution-evidence-window.js";
import { newestRunStart } from "./newest-run.js";
import type { RepositorySupplementalSource } from "./types.js";

/** The reads an execution evidence collection uses; `get` and `listNewestFirst` enable resuming. */
export type ExecutionEvidenceEvents = Pick<EventStore, "latest" | "list"> &
  Partial<Pick<EventStore, "get" | "listNewestFirst">>;

const newestPageSize = 1_000;

/**
 * The longest run of the newest execution events within both bounds, oldest first, read newest
 * first from the store's type index. It equals what `ExecutionEventWindow` keeps after observing
 * the snapshot from its first event: that window is the longest suffix within both bounds, and an
 * event too large for the byte bound ends the suffix in both.
 */
function newestExecutionSources(
  listNewestFirst: NonNullable<EventStore["listNewestFirst"]>,
  head: EventEnvelope,
  maximumEvents: number,
  maximumBytes: number,
): RepositorySupplementalSource[] {
  const newest: RepositorySupplementalSource[] = [];
  const ids = new Set<string>();
  let bytes = 0;
  let beforeSeq = head.seq + 1;
  while (true) {
    const page = listNewestFirst({
      types: EXECUTION_EVENT_TYPES,
      beforeSeq,
      limit: newestPageSize,
    });
    for (const event of page) {
      if (event.seq >= beforeSeq || event.projectId !== head.projectId || ids.has(event.eventId))
        return executionEvidenceFailure();
      beforeSeq = event.seq;
      const source = executionEventSource(event) ?? executionEvidenceFailure();
      const size = Buffer.byteLength(source.content);
      if (newest.length >= maximumEvents || bytes + size > maximumBytes) return newest.reverse();
      newest.push(source);
      ids.add(event.eventId);
      bytes += size;
    }
    if (page.length < newestPageSize) return newest.reverse();
  }
}

/**
 * ADR-0778: the most recent execution events of the verified snapshot through the observed head,
 * within both bounds, oldest first. With `anchorRoot`, a collection resumes after the recorded
 * anchor: it proves the head extends the anchor, validates each execution event appended since,
 * and extends the carried window (ADR-0794) from the event that window runs through (ADR-0813),
 * or reads the window newest first when none holds. Without a usable anchor it walks and validates the whole
 * history as ADR-0554 specifies, which also renews the daily audit. Either way it records the head
 * as the next anchor. Every failure is the caller's to classify.
 */
export function collectVerifiedExecutionWindow(
  input: ExecutionWindowInput,
): RepositorySupplementalSource[] {
  const { maximumEvents, maximumBytes } = input;
  const head = input.events.latest();
  if (head === null) return [];
  return newestWithin(throughHead(input, head, "within_bounds"), { maximumEvents, maximumBytes });
}

/**
 * ADR-1199: brings the carried window through `head`, the store's latest event, as a collection
 * does, and reads none of the members it already held, so its cost is that of the events appended
 * since. A lock that another connection keeps leaves the window where it was, so a reader checks
 * which event the window runs through.
 */
export function advanceVerifiedExecutionWindow(
  input: ExecutionWindowInput & { anchorRoot: string; head: EventEnvelope },
): void {
  throughHead(input, input.head, "newest_only");
}

interface ExecutionWindowInput {
  events: ExecutionEvidenceEvents;
  maximumEvents: number;
  maximumBytes: number;
  /** The checkout whose private state holds the anchor; without it every call walks everything. */
  anchorRoot?: string;
  now?: Date;
}

/**
 * The window through the head, recorded with the next anchor. Of a carried window it holds the
 * members that `read` names, so only `within_bounds` gives every source the bounds allow.
 */
function throughHead(
  input: ExecutionWindowInput,
  head: EventEnvelope,
  read: CarriedMembersRead,
): RepositorySupplementalSource[] {
  const { events } = input;
  if (!Number.isSafeInteger(head.seq) || head.seq < 1) return executionEvidenceFailure();
  const now = input.now ?? new Date();
  const anchor =
    input.anchorRoot === undefined
      ? null
      : usableExecutionEvidenceAnchor({
          events,
          anchor: readExecutionEvidenceAnchor(input.anchorRoot),
          head,
          now,
        });
  const bounds = { maximumEvents: input.maximumEvents, maximumBytes: input.maximumBytes };
  // A usable anchor implies a root and a store that offers `get`.
  const carried =
    anchor === null
      ? null
      : readCarriedExecutionWindow({
          root: input.anchorRoot!,
          head,
          events: { get: (eventId) => events.get!(eventId) },
          bounds,
          read,
        });
  // ADR-0813: a carried window resumes from the event it runs through, which a collection that
  // wrote only the anchor may have left behind or ahead of the anchor.
  const from = carried?.through ?? anchor;
  // A full walk keeps the window; a carried one keeps what was appended since it.
  const observed = new ExecutionEventWindow(
    carried?.bounds.maximumEvents ?? bounds.maximumEvents,
    carried?.bounds.maximumBytes ?? bounds.maximumBytes,
  );
  visitEventSnapshot({
    events,
    throughSeq: head.seq,
    throughHash: head.eventHash,
    ...(from === null ? {} : { from: { seq: from.seq, eventHash: from.eventHash } }),
    visit: (event) => {
      if (event.projectId !== head.projectId) return executionEvidenceFailure();
      // Without a carried window a resumed walk only validates; the window is read newest first.
      if (anchor === null || carried !== null) observed.observe(event);
      else executionEventSource(event);
    },
  });
  const kept = keptWindow({ events, head, bounds, carried, observed, resumed: anchor !== null });
  if (input.anchorRoot !== undefined) {
    writeExecutionEvidenceAnchor(
      input.anchorRoot,
      anchorAt(head, anchor === null ? now : new Date(anchor.auditedAt)),
    );
    if (carried === null || head.seq !== carried.through.seq)
      writeCarriedExecutionWindow({
        root: input.anchorRoot,
        head,
        bounds: kept.bounds,
        change: kept.change,
        carried,
      });
  }
  return kept.sources;
}

/**
 * The window through the head, and how the recorded window changes to become it: the full walk's,
 * the carried window extended by what was appended since it, or the window read newest first.
 * When the appended events alone overflowed the carried bounds, they are the whole window. A
 * carried window's sources are only its newest within this reader's bounds (ADR-0834), so the
 * extension is written as an append that the database trims to the kept bounds.
 */
function keptWindow(input: {
  events: ExecutionEvidenceEvents;
  head: EventEnvelope;
  bounds: ExecutionWindowBounds;
  carried: CarriedExecutionWindow | null;
  observed: ExecutionEventWindow;
  resumed: boolean;
}): {
  bounds: ExecutionWindowBounds;
  sources: RepositorySupplementalSource[];
  change: CarriedWindowChange;
} {
  const { carried, observed } = input;
  const replaced = (bounds: ExecutionWindowBounds, sources: RepositorySupplementalSource[]) => ({
    bounds,
    sources,
    change: { kind: "replace" as const, insert: sources },
  });
  if (carried !== null) {
    const appended = observed.sources();
    if (!observed.complete()) return replaced(carried.bounds, appended);
    return {
      bounds: carried.bounds,
      sources: [...carried.sources, ...appended],
      change: { kind: "append", insert: appended },
    };
  }
  if (!input.resumed) return replaced(input.bounds, observed.sources());
  return replaced(
    input.bounds,
    newestExecutionSources(
      (options) => input.events.listNewestFirst!(options),
      input.head,
      input.bounds.maximumEvents,
      input.bounds.maximumBytes,
    ),
  );
}

/** The longest suffix of `sources` within both bounds. */
function newestWithin(
  sources: readonly RepositorySupplementalSource[],
  bounds: ExecutionWindowBounds,
): RepositorySupplementalSource[] {
  return sources.slice(
    newestRunStart(
      (index) => Buffer.byteLength(sources[index]!.content),
      { oldest: 0, end: sources.length - 1 },
      bounds,
    ),
  );
}
