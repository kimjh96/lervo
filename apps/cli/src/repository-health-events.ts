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
const ACTIVITY_WINDOW_MS = 8 * 86_400_000;
/** Stage records are kept whole; activity is bounded by its window and the scan bound alone. */
const MAXIMUM_STAGE_EVENTS = 10_000;
const MAXIMUM_SCANNED = 250_000;
const STOPPED = new Set([
  "waiting_review",
  "waiting_authority",
  "attention_required",
  "recovery_required",
  "retry_scheduled",
]);

/** ADR-0804: one turn's activity, reduced to what Find counts. */
export interface HealthActivity {
  type: string;
  occurredAt: string;
  selectedCount: number;
  pathMentionCount: number;
}

export interface HealthEventHistory {
  /** Stage and convergence records. */
  events: EventEnvelope[];
  /** Per-turn activity of the last eight days, oldest first. */
  activity: HealthActivity[];
  complete: boolean;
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
  const payload = event.payload as { selectedCount?: unknown; pathMentionCount?: unknown };
  return {
    type: event.type,
    occurredAt: event.occurredAt,
    selectedCount: counted(payload.selectedCount),
    pathMentionCount: counted(payload.pathMentionCount),
  };
}

/**
 * Bounded typed pages, off the critical path. Stage records are kept whole so a long stop keeps
 * its start; per-turn activity older than eight days is dropped and the rest kept in its reduced
 * form, so prompt volume alone never turns the history partial. Overflow cannot masquerade as a
 * seven-day zero.
 */
export function readHealthEventHistory(
  events: HistoryEvents,
  now = new Date(),
): HealthEventHistory {
  return fullHealthScan(events, now).history;
}

/**
 * ADR-0804: with newest-first pages, activity is read back from the head only until it leaves the
 * window, and stage records forward up to the same event, so the scan follows the window and the
 * stage count rather than the store's age. The forward scan then adds what arrived meanwhile.
 * Activity is appended in time order, so the first older event ends the window.
 */
function fullHealthScan(events: HistoryEvents, now: Date): HistoryScan {
  const empty = { events: [], activity: [] };
  if (events.listNewestFirst === undefined) return scanHealthEvents(events, empty, null, now);
  const activityStart = now.getTime() - ACTIVITY_WINDOW_MS;
  const activity: HealthActivity[] = [];
  let head: HistoryScan["anchor"] = null;
  let beforeSeq: number | undefined;
  let scanned = 0;
  let reachedStart = false;
  while (!reachedStart && scanned < MAXIMUM_SCANNED) {
    const page = events.listNewestFirst({
      types: ACTIVITY_TYPES,
      limit: Math.min(1_000, MAXIMUM_SCANNED - scanned),
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    if (page.length === 0) reachedStart = true;
    for (const event of page) {
      scanned += 1;
      if (beforeSeq !== undefined && event.seq >= beforeSeq)
        throw new Error("Health event history did not advance.");
      beforeSeq = event.seq;
      head ??= { eventId: event.eventId, seq: event.seq };
      const at = Date.parse(event.occurredAt);
      if (at < activityStart) {
        reachedStart = true;
        break;
      }
      if (!Number.isNaN(at)) activity.push(healthActivity(event));
    }
  }
  if (!reachedStart) return { history: { ...empty, activity, complete: false }, anchor: head };
  if (head === null) return scanHealthEvents(events, empty, null, now);
  activity.reverse();
  const stages: EventEnvelope[] = [];
  let afterSeq = 0;
  for (;;) {
    const page = events.list({ afterSeq, limit: 1_000, types: STAGE_TYPES });
    const below = page.filter((event) => event.seq < head.seq);
    if (below.some((event) => event.seq <= afterSeq))
      throw new Error("Health event history did not advance.");
    stages.push(...below);
    if (stages.length > MAXIMUM_STAGE_EVENTS) {
      stages.length = MAXIMUM_STAGE_EVENTS;
      return { history: { events: stages, activity, complete: false }, anchor: head };
    }
    if (below.length < page.length || page.length === 0) break;
    afterSeq = page.at(-1)!.seq;
  }
  return scanHealthEvents(events, { events: stages, activity }, head, now);
}

/** Continues from `anchor` over `kept`; a full read starts with neither. */
function scanHealthEvents(
  events: Pick<EventStore, "list">,
  kept: Pick<HealthEventHistory, "events" | "activity">,
  anchor: HistoryScan["anchor"],
  now: Date,
): HistoryScan {
  const activityStart = now.getTime() - ACTIVITY_WINDOW_MS;
  const recent = (item: { occurredAt: string }) => Date.parse(item.occurredAt) >= activityStart;
  const stages = [...kept.events];
  // Activity that aged out of the window since the last read leaves the cached history too.
  const activity = kept.activity.filter(recent);
  const history = (complete: boolean) => ({ events: stages, activity, complete });
  let afterSeq = anchor?.seq ?? 0;
  let last = anchor;
  let scanned = 0;
  while (scanned < MAXIMUM_SCANNED) {
    const page = events.list({
      afterSeq,
      limit: Math.min(1_000, MAXIMUM_SCANNED - scanned),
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
        continue;
      }
      if (!STAGE_TYPES.includes(event.type)) continue;
      stages.push(event);
      if (stages.length > MAXIMUM_STAGE_EVENTS) {
        stages.length = MAXIMUM_STAGE_EVENTS;
        return { history: history(false), anchor: last };
      }
    }
  }
  return { history: history(false), anchor: last };
}

interface CachedHistory {
  events: EventEnvelope[];
  activity: HealthActivity[];
  anchor: NonNullable<HistoryScan["anchor"]>;
}
/** ADR-0599: one cached history per repository in a long-lived resident process. */
const cachedHistories = new Map<string, CachedHistory>();
const MAXIMUM_CACHED_HISTORIES = 64;

/**
 * ADR-0599: the same history as `readHealthEventHistory`, read from where the previous read in
 * this process stopped. The cache is kept only for a complete history whose last event still
 * sits at its sequence; a replaced store, a sequence regression, or a partial read starts over.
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
    ? scanHealthEvents(events, cached, cached.anchor, now)
    : fullHealthScan(events, now);
  if (scan.history.complete && scan.anchor !== null) {
    if (cachedHistories.size >= MAXIMUM_CACHED_HISTORIES)
      cachedHistories.delete(cachedHistories.keys().next().value!);
    cachedHistories.set(key, {
      events: scan.history.events,
      activity: scan.history.activity,
      anchor: scan.anchor,
    });
  }
  return scan.history;
}

export interface RecordedStop {
  since: string;
  until: string | null;
  state: string;
  reason: string | null;
}

/** Stage time is a stop time; obligation backlog age is deliberately never substituted for it. */
export function recordedConvergenceStops(history: HealthEventHistory, now: Date): RecordedStop[] {
  const open = new Map<string, RecordedStop>();
  const closed: RecordedStop[] = [];
  for (const event of history.events) {
    const at = Date.parse(event.occurredAt);
    if (!Number.isFinite(at) || at > now.getTime()) continue;
    const p = event.payload as Record<string, unknown>;
    const id = typeof p.obligationId === "string" ? p.obligationId : null;
    if (id === null || !event.type.startsWith("repository.knowledge.")) continue;
    const state = typeof p.state === "string" ? p.state : "current";
    const reason = typeof p.failureCode === "string" ? p.failureCode : null;
    const previous = open.get(id);
    if (previous !== undefined && (!STOPPED.has(state) || previous.reason !== reason)) {
      closed.push({ ...previous, until: event.occurredAt });
      open.delete(id);
    }
    if (STOPPED.has(state) && !open.has(id)) {
      open.set(id, { since: event.occurredAt, until: null, state, reason });
    }
  }
  return [...closed, ...open.values()].filter((stop) => Date.parse(stop.since) <= now.getTime());
}
