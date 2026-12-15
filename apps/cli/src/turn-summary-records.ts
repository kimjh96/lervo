// The records `turn.summary` reads for the turns it is asked about, bounded by the turns' time span
// in sequence: a store's cost per request follows the turns asked, not the session's or the
// repository's history (pli_40e6c402). No store indexes time, so the span's first sequence is found
// by halving sequences, where records of one kind are appended in time order to within the margin.
import type { ProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";

/** Records one store page holds; a bounded read reads at most one page past its span. */
const PAGE = 100;
/** Records a search probe reads at a time: a session run holds a prompt context every few records. */
const PROBE_PAGE = 16;
/**
 * How much later a record's time may be than that of a record of its kind appended after it: a
 * writer stamps a record before it appends it. Measured in the lervo stores on 2026-12-15: at most
 * 27 s among deliveries, 7.5 s among prompt contexts, and 6.6 s among usage records.
 */
const RECORDING_ORDER_MARGIN_MS = 2 * 60 * 1000;
/**
 * How long after the span a delivery's observation is looked for: Lervo records it when it reads
 * the turn's transcript, at most 10.5 hours after the turn's last delivery in the lervo knowledge
 * store on 2026-12-15 (p99 20 minutes). Two other repositories on the same Mac had 14 observations
 * later than a day (at most 79.4 hours), none of which reached a rule, so no count changed. An
 * observation recorded later is not counted.
 */
const DELIVERY_OBSERVATION_REACH_MS = 24 * 60 * 60 * 1000;

const CONTEXT = "terminal.context.prepared";
const OBSERVED = "terminal.turn.observed";
const SELECTED = "context.selected";
const CHANGE = "repository.change.completed";
const USAGE = "resource.usage.recorded";
const DELIVERY_RECORDED = "knowledge.delivery.recorded";
const DELIVERY_OBSERVED = "knowledge.delivery.observed";
/** The session run's records a turn summary reads. */
const TURN_TYPES = new Set([CONTEXT, OBSERVED, SELECTED, CHANGE]);

type EventReader = Pick<ProjectStorage["events"], "list" | "latestSeq">;

/** The asked turns' time span: from `sinceMs`, and before `untilMs` when the last turn has an end. */
export interface TurnSpan {
  readonly sinceMs: number;
  readonly untilMs?: number | undefined;
}

const timeOf = (event: EventEnvelope) => Date.parse(event.occurredAt);
const payload = (event: EventEnvelope) => event.payload as Record<string, unknown>;

/**
 * Reads the events `query` names after `afterSeq`, oldest first, a page at a time, up to the
 * first event `past` says lies beyond the read, or until the store has no more. SQLite answers one
 * type in a run through the type index, a scan of every run's records of that type, so a run is
 * read whole and filtered.
 */
function readUntil(
  events: EventReader,
  query: { readonly runId: string } | { readonly types: readonly string[] },
  afterSeq: number,
  past: (event: EventEnvelope) => boolean,
  limit = PAGE,
): EventEnvelope[] {
  const read: EventEnvelope[] = [];
  let from = afterSeq;
  for (;;) {
    const page = events.list({ ...query, afterSeq: from, limit });
    for (const event of page) {
      if (past(event)) return read;
      read.push(event);
    }
    if (page.length < limit) return read;
    from = page.at(-1)!.seq;
  }
}

/**
 * The sequence after which every record `first` finds stamped at or after `sinceMs` lies. `first`
 * names the earliest record of a kind after a sequence. The search keeps the least sequence whose
 * next record is stamped no earlier than the margin before `sinceMs`: the record at that sequence
 * is stamped earlier still, so every record appended before it is stamped before `sinceMs`.
 */
function sequenceBefore(
  events: EventReader,
  first: (afterSeq: number) => EventEnvelope | undefined,
  sinceMs: number,
): number {
  const reaches = (afterSeq: number) => {
    const next = first(afterSeq);
    return next === undefined || timeOf(next) >= sinceMs - RECORDING_ORDER_MARGIN_MS;
  };
  let low = 0;
  let high = events.latestSeq?.() ?? Number.MAX_SAFE_INTEGER;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (reaches(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Whether `event` is stamped past the span's end by more than `reachMs`, closing a read. */
const pastSpan = (span: TurnSpan, reachMs: number) => (event: EventEnvelope) =>
  span.untilMs !== undefined && timeOf(event) >= span.untilMs + reachMs;

/** The first prompt context of the session run after `afterSeq`, read through the run's index. */
function firstContext(events: EventReader, runId: string, afterSeq: number) {
  let context: EventEnvelope | undefined;
  readUntil(
    events,
    { runId },
    afterSeq,
    (event) => {
      if (event.type === CONTEXT) context = event;
      return context !== undefined;
    },
    PROBE_PAGE,
  );
  return context;
}

/**
 * The session's records for the span: its first prompt context, which tells whether the span opens
 * the session; its contexts, observations, selections, and changes in the span; the observations,
 * selections, and changes of the span's contexts appended after it; and the workspace's usage
 * records from the span's first context to the span's end.
 */
export function readSessionTurnRecords(
  events: EventReader,
  runs: { readonly session: string; readonly usage: string },
  span: TurnSpan,
): { session: EventEnvelope[]; usage: EventEnvelope[]; changes: EventEnvelope[] } {
  const opening = firstContext(events, runs.session, 0);
  const from = sequenceBefore(
    events,
    (afterSeq) => firstContext(events, runs.session, afterSeq),
    span.sinceMs,
  );
  const inSpan = readUntil(
    events,
    { runId: runs.session },
    from,
    (event) => event.type === CONTEXT && pastSpan(span, RECORDING_ORDER_MARGIN_MS)(event),
  ).filter((event) => TURN_TYPES.has(event.type));
  const session = [
    ...(opening === undefined || inSpan.some((event) => event.eventId === opening.eventId)
      ? []
      : [opening]),
    ...inSpan,
    ...lateTurnRecords(events, runs.session, span, inSpan),
  ];
  const first = session.find((event) => event.type === CONTEXT && timeOf(event) >= span.sinceMs);
  const usage =
    first === undefined
      ? []
      : readUntil(
          events,
          { runId: runs.usage },
          first.seq - 1,
          (event) => event.type === USAGE && pastSpan(span, RECORDING_ORDER_MARGIN_MS)(event),
        ).filter((event) => event.type === USAGE);
  return {
    session: session.filter((event) => event.type !== CHANGE),
    usage,
    changes: session.filter((event) => event.type === CHANGE),
  };
}

/**
 * An observation can be appended after later turns' contexts, so the read goes on past the span
 * until every context in it has one, and through the change of the last: a change is appended
 * right after its observation, in the same transaction. A context that never gets one reads the
 * run to its end.
 */
function lateTurnRecords(
  events: EventReader,
  runId: string,
  span: TurnSpan,
  read: readonly EventEnvelope[],
): EventEnvelope[] {
  const last = read.at(-1);
  if (last === undefined || span.untilMs === undefined) return [];
  const observed = new Set(
    read.filter((event) => event.type === OBSERVED).map((event) => payload(event).contextEventId),
  );
  const waiting = new Set(
    read
      .filter(
        (event) =>
          event.type === CONTEXT &&
          timeOf(event) >= span.sinceMs &&
          timeOf(event) < span.untilMs! &&
          !observed.has(event.eventId),
      )
      .map((event) => event.eventId),
  );
  if (waiting.size === 0) return [];
  let closing = false;
  return readUntil(events, { runId }, last.seq, (event) => {
    if (!TURN_TYPES.has(event.type)) return false;
    if (closing) return event.type !== CHANGE;
    if (event.type === OBSERVED) {
      waiting.delete(payload(event).contextEventId as string);
      closing = waiting.size === 0;
    }
    return false;
  }).filter((event) => TURN_TYPES.has(event.type) && event.type !== CONTEXT);
}

/**
 * The knowledge store's deliveries stamped in the span, and their observations recorded up to a
 * day past it, filtered to the session.
 */
export function readTurnDeliveries(
  events: EventReader,
  sessionDigest: string,
  span: TurnSpan,
): { recorded: EventEnvelope[]; observed: EventEnvelope[] } {
  const from = sequenceBefore(
    events,
    (afterSeq) => events.list({ types: [DELIVERY_RECORDED], afterSeq, limit: 1 })[0],
    span.sinceMs,
  );
  const ofSession = (event: EventEnvelope) => payload(event).sessionDigest === sessionDigest;
  return {
    recorded: readUntil(
      events,
      { types: [DELIVERY_RECORDED] },
      from,
      pastSpan(span, RECORDING_ORDER_MARGIN_MS),
    ).filter(ofSession),
    observed: readUntil(
      events,
      { types: [DELIVERY_OBSERVED] },
      from,
      pastSpan(span, DELIVERY_OBSERVATION_REACH_MS),
    ).filter(ofSession),
  };
}
