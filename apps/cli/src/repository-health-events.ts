import { convergenceStopShownEventSchemaVersion } from "@lervo/event-contract";
import type { EventEnvelope } from "@lervo/schemas";
import type { EventStore } from "@lervo/storage-contract";

const STAGE_TYPES = [
  "repository.knowledge.stage.recorded",
  "repository.knowledge.convergence.recorded",
];
/** Per-turn activity grows with every prompt, so only its recent window is retained. */
const ACTIVITY_TYPES = [
  "context.injected",
  "context.referenced",
  "terminal.context.prepared",
  "terminal.turn.observed",
];
const TYPES = [...ACTIVITY_TYPES, ...STAGE_TYPES];
/** Activity and closed stops older than this are not kept, so nothing older can be read. */
export const HEALTH_ACTIVITY_WINDOW_MS = 8 * 86_400_000;
/** One read's bound on each kind of record it scans, and on what a history keeps of each. */
const MAXIMUM_SCANNED = 250_000;
const PAGE = 1_000;
const STOPPED = new Set([
  "waiting_review",
  "waiting_authority",
  "attention_required",
  "recovery_required",
  "retry_scheduled",
]);

/** ADR-0804: one turn's activity, reduced to what Find counts and what stop reporting reads. */
export interface HealthActivity {
  type: string;
  occurredAt: string;
  selectedCount: number;
  /** Null when the turn's last message was unavailable, so what it cited is unknown. */
  pathMentionCount: number | null;
  /**
   * Whether a prepared turn's context carried a convergence stop line (ADR-0852 decision 7). Null
   * when the event cannot say: another type, or a schema version that records no line.
   */
  stopShown: boolean | null;
}

export interface RecordedStop {
  since: string;
  until: string | null;
  state: string;
  reason: string | null;
}

/**
 * ADR-0804: stage records folded, as they are read, into the stops they open and close, so the
 * history keeps only what the stop measures use: open stops, and those that closed in the window.
 */
export interface StopLedger {
  /** Stops still open, by obligation. */
  open: Map<string, RecordedStop>;
  /** Stops that closed inside the history window, in the order they closed. */
  closed: RecordedStop[];
  /** Stage records dated after the read, folded in order once the clock reaches them. */
  pending: EventEnvelope[];
}

export interface HealthEventHistory {
  stops: StopLedger;
  /** Per-turn activity of the last eight days, oldest first. */
  activity: HealthActivity[];
  /** Every stage record up to the read was folded; the stop measures need it. */
  stagesComplete: boolean;
  /** Every activity record of the window was read; Find and stop reporting need it. */
  activityComplete: boolean;
}

type HistoryEvents = Pick<EventStore, "list"> & Partial<Pick<EventStore, "listNewestFirst">>;

interface HistoryScan {
  history: HealthEventHistory;
  /** The last typed event scanned, or null when the store held none. */
  anchor: { eventId: string; seq: number } | null;
}

const counted = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0;

export function healthActivity(event: EventEnvelope): HealthActivity {
  const payload = event.payload as {
    selectedCount?: unknown;
    pathMentionCount?: unknown;
    referenceTelemetry?: unknown;
    convergenceStopShown?: unknown;
  };
  const recordsStopLine =
    event.type === "terminal.context.prepared" &&
    event.schemaVersion >= convergenceStopShownEventSchemaVersion;
  return {
    type: event.type,
    occurredAt: event.occurredAt,
    selectedCount: counted(payload.selectedCount),
    pathMentionCount:
      payload.referenceTelemetry === "unavailable" ? null : counted(payload.pathMentionCount),
    stopShown: recordsStopLine ? payload.convergenceStopShown !== undefined : null,
  };
}

const emptyHistory = (): HealthEventHistory => ({
  stops: { open: new Map(), closed: [], pending: [] },
  activity: [],
  stagesComplete: true,
  activityComplete: true,
});

/** Stage time is a stop time; obligation backlog age is deliberately never substituted for it. */
function foldStage(ledger: StopLedger, event: EventEnvelope, now: Date): void {
  const at = Date.parse(event.occurredAt);
  if (Number.isNaN(at)) return;
  if (at > now.getTime()) {
    ledger.pending.push(event);
    return;
  }
  const p = event.payload as Record<string, unknown>;
  if (typeof p.obligationId !== "string") return;
  const id = p.obligationId;
  const state = typeof p.state === "string" ? p.state : "current";
  const reason = typeof p.failureCode === "string" ? p.failureCode : null;
  const previous = ledger.open.get(id);
  if (previous !== undefined && (!STOPPED.has(state) || previous.reason !== reason)) {
    if (at >= now.getTime() - HEALTH_ACTIVITY_WINDOW_MS)
      ledger.closed.push({ ...previous, until: event.occurredAt });
    ledger.open.delete(id);
  }
  if (STOPPED.has(state) && !ledger.open.has(id)) {
    ledger.open.set(id, { since: event.occurredAt, until: null, state, reason });
  }
}

/**
 * Bounded typed pages, off the critical path. Stage records are folded into a stop ledger so a
 * long stop keeps its start at any stage volume; per-turn activity older than eight days is
 * dropped and the rest kept in its reduced form. Each part carries its own completeness, so
 * overflow of one cannot masquerade as a zero in the other.
 */
export function readHealthEventHistory(
  events: HistoryEvents,
  now = new Date(),
): HealthEventHistory {
  return fullHealthScan(events, now).history;
}

/**
 * ADR-0804: with newest-first pages, activity is read back from the head only until it leaves the
 * window, and stage records forward by their type index up to the same event, each under its own
 * scan bound, so the scan follows the window and the stage count rather than the store's age. The
 * forward scan then adds what arrived meanwhile. Activity is not stored in time order (a turn settled
 * late keeps its own time), so only a whole page older than the window ends it, never one record.
 */
function fullHealthScan(events: HistoryEvents, now: Date): HistoryScan {
  if (events.listNewestFirst === undefined)
    return scanHealthEvents(events, emptyHistory(), null, now);
  const activityStart = now.getTime() - HEALTH_ACTIVITY_WINDOW_MS;
  const history = emptyHistory();
  let head: HistoryScan["anchor"] = null;
  let beforeSeq: number | undefined;
  let scanned = 0;
  let reachedStart = false;
  // One page past the bound, so a window that holds just under it still sees the page that ends it.
  while (!reachedStart && scanned < MAXIMUM_SCANNED + PAGE) {
    const page = events.listNewestFirst({
      types: ACTIVITY_TYPES,
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    reachedStart = true;
    for (const event of page) {
      scanned += 1;
      if (beforeSeq !== undefined && event.seq >= beforeSeq)
        throw new Error("Health event history did not advance.");
      beforeSeq = event.seq;
      head ??= { eventId: event.eventId, seq: event.seq };
      if (!(Date.parse(event.occurredAt) >= activityStart)) continue;
      reachedStart = false;
      history.activity.push(healthActivity(event));
    }
  }
  if (head === null) return scanHealthEvents(events, history, null, now);
  history.activity.reverse();
  history.activityComplete = reachedStart;
  let afterSeq = 0;
  let stages = 0;
  for (;;) {
    if (stages >= MAXIMUM_SCANNED) {
      history.stagesComplete = false;
      break;
    }
    const page = events.list({
      afterSeq,
      limit: Math.min(PAGE, MAXIMUM_SCANNED - stages),
      types: STAGE_TYPES,
    });
    const below = page.filter((event) => event.seq < head.seq);
    if (below.some((event) => event.seq <= afterSeq))
      throw new Error("Health event history did not advance.");
    stages += below.length;
    for (const event of below) foldStage(history.stops, event, now);
    if (below.length < page.length || page.length === 0) break;
    afterSeq = page.at(-1)!.seq;
  }
  return scanHealthEvents(events, history, head, now);
}

/** Continues from `anchor` over `kept`, which it owns; a full read starts with neither. */
function scanHealthEvents(
  events: Pick<EventStore, "list">,
  kept: HealthEventHistory,
  anchor: HistoryScan["anchor"],
  now: Date,
): HistoryScan {
  const activityStart = now.getTime() - HEALTH_ACTIVITY_WINDOW_MS;
  const recent = (item: { occurredAt: string }) => Date.parse(item.occurredAt) >= activityStart;
  const stops = kept.stops;
  // What aged out of the window since the last read leaves the cached history too.
  stops.closed = stops.closed.filter((stop) => recent({ occurredAt: stop.until! }));
  for (const event of stops.pending.splice(0)) foldStage(stops, event, now);
  const activity = kept.activity.filter(recent);
  // A resumed read adds to what earlier reads kept, so the bound on one scan does not bound it. At
  // the bound a full read stops before it can see the window's start, and this one says the same.
  const history = (finished: boolean): HealthEventHistory => ({
    stops,
    activity: activity.slice(-MAXIMUM_SCANNED),
    stagesComplete: kept.stagesComplete && finished && stops.closed.length < MAXIMUM_SCANNED,
    activityComplete: kept.activityComplete && finished && activity.length < MAXIMUM_SCANNED,
  });
  let afterSeq = anchor?.seq ?? 0;
  let last = anchor;
  let scanned = 0;
  while (scanned < MAXIMUM_SCANNED) {
    const page = events.list({
      afterSeq,
      limit: Math.min(PAGE, MAXIMUM_SCANNED - scanned),
      types: TYPES,
    });
    if (page.length === 0) return { history: history(true), anchor: last };
    for (const event of page) {
      scanned += 1;
      if (event.seq <= afterSeq) throw new Error("Health event history did not advance.");
      afterSeq = event.seq;
      last = { eventId: event.eventId, seq: event.seq };
      if (ACTIVITY_TYPES.includes(event.type)) {
        if (recent(event)) activity.push(healthActivity(event));
      } else if (STAGE_TYPES.includes(event.type)) foldStage(stops, event, now);
    }
  }
  return { history: history(false), anchor: last };
}

interface CachedHistory {
  history: HealthEventHistory;
  anchor: NonNullable<HistoryScan["anchor"]>;
}
/** ADR-0599: one cached history per repository in a long-lived resident process. */
const cachedHistories = new Map<string, CachedHistory>();
const MAXIMUM_CACHED_HISTORIES = 64;

/** A resumed read folds into its own ledger, so a history already returned never changes. */
const resumed = ({ stops, activity }: HealthEventHistory): HealthEventHistory => ({
  stops: {
    open: new Map(stops.open),
    closed: stops.closed,
    pending: [...stops.pending],
  },
  activity,
  stagesComplete: true,
  activityComplete: true,
});

/**
 * ADR-0599: the same history as `readHealthEventHistory`, read from where the previous read in
 * this process stopped. The cache is kept only for a history complete in both parts whose last
 * event still sits at its sequence; a replaced store, a sequence regression, or a partial read
 * starts over.
 */
export function readHealthEventHistoryIncrementally(
  key: string,
  events: HistoryEvents & Pick<EventStore, "get">,
  now = new Date(),
): HealthEventHistory {
  const cached = cachedHistories.get(key);
  cachedHistories.delete(key);
  const resumable =
    cached !== undefined && events.get(cached.anchor.eventId)?.seq === cached.anchor.seq;
  const scan = resumable
    ? scanHealthEvents(events, resumed(cached.history), cached.anchor, now)
    : fullHealthScan(events, now);
  const { history, anchor } = scan;
  if (history.stagesComplete && history.activityComplete && anchor !== null) {
    if (cachedHistories.size >= MAXIMUM_CACHED_HISTORIES)
      cachedHistories.delete(cachedHistories.keys().next().value!);
    cachedHistories.set(key, { history, anchor });
  }
  return history;
}

/** Every stop that closed inside the history window, then every open one. */
export function recordedConvergenceStops(history: HealthEventHistory, now: Date): RecordedStop[] {
  return [...history.stops.closed, ...history.stops.open.values()].filter(
    (stop) => Date.parse(stop.since) <= now.getTime(),
  );
}
