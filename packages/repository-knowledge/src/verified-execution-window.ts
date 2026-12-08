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
 * and reads the window newest first. Without a usable anchor it walks and validates the whole
 * history as ADR-0554 specifies, which also renews the daily audit. Either way it records the head
 * as the next anchor. Every failure is the caller's to classify.
 */
export function collectVerifiedExecutionWindow(input: {
  events: ExecutionEvidenceEvents;
  maximumEvents: number;
  maximumBytes: number;
  /** The checkout whose private state holds the anchor; without it every call walks everything. */
  anchorRoot?: string;
  now?: Date;
}): RepositorySupplementalSource[] {
  const { events } = input;
  const head = events.latest();
  if (head === null) return [];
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
  const window = new ExecutionEventWindow(input.maximumEvents, input.maximumBytes);
  visitEventSnapshot({
    events,
    throughSeq: head.seq,
    throughHash: head.eventHash,
    ...(anchor === null ? {} : { from: { seq: anchor.seq, eventHash: anchor.eventHash } }),
    visit: (event) => {
      if (event.projectId !== head.projectId) return executionEvidenceFailure();
      // A resumed walk only validates; the window is read newest first below.
      if (anchor === null) window.observe(event);
      else executionEventSource(event);
    },
  });
  const sources =
    anchor === null
      ? window.sources()
      : newestExecutionSources(
          (options) => events.listNewestFirst!(options),
          head,
          input.maximumEvents,
          input.maximumBytes,
        );
  if (input.anchorRoot !== undefined)
    writeExecutionEvidenceAnchor(
      input.anchorRoot,
      anchorAt(head, anchor === null ? now : new Date(anchor.auditedAt)),
    );
  return sources;
}
