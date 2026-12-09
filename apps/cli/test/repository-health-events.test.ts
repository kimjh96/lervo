import type { EventEnvelope } from "@lervo/schemas";
import type { ListEventsOptions } from "@lervo/storage-contract";
import { describe, expect, it } from "vitest";

import {
  readHealthEventHistory,
  readHealthEventHistoryIncrementally,
} from "../src/repository-health-events.js";

const DAY = 86_400_000;

function event(
  type: string,
  seq: number,
  occurredAt: string,
  payload: Record<string, unknown> = {},
): EventEnvelope {
  return { eventId: `evt_${seq}`, type, seq, occurredAt, payload } as unknown as EventEnvelope;
}

const STAGE = "repository.knowledge.stage.recorded";
const stage = (seq: number, occurredAt: string, state: string) =>
  event(STAGE, seq, occurredAt, { obligationId: "a", state });

/**
 * An event store over `stored` that records every page it was asked for. Without `newestFirst` it
 * is a store that can only page forward.
 */
function store(stored: EventEnvelope[], { newestFirst = true } = {}) {
  const pages: number[] = [];
  const backward: number[] = [];
  const listNewestFirst = ({
    types,
    beforeSeq = Number.MAX_SAFE_INTEGER,
    limit = 100,
  }: {
    types: readonly string[];
    beforeSeq?: number;
    limit?: number;
  }) => {
    backward.push(beforeSeq);
    const page: EventEnvelope[] = [];
    for (let index = stored.length - 1; index >= 0 && page.length < limit; index -= 1) {
      const item = stored[index]!;
      if (item.seq < beforeSeq && types.includes(item.type)) page.push(item);
    }
    return page;
  };
  return {
    stored,
    pages,
    backward,
    list: ({ afterSeq = 0, limit = 1000, types }: ListEventsOptions = {}) => {
      pages.push(afterSeq);
      return stored
        .filter((item) => item.seq > afterSeq && (types === undefined || types.includes(item.type)))
        .slice(0, limit);
    },
    get: (eventId: string) => stored.find((item) => item.eventId === eventId) ?? null,
    ...(newestFirst ? { listNewestFirst } : {}),
  };
}

describe("full health history read (ADR-0804)", () => {
  it("reads activity back only to the window, however old the store is", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const old = Array.from({ length: 250_000 }, (_, index) =>
      event("terminal.turn.observed", index + 2, "2026-09-01T00:00:00Z"),
    );
    const stored = [
      stage(1, "2026-08-01T00:00:00Z", "attention_required"),
      ...old,
      event("terminal.turn.observed", 250_002, "2026-11-19T00:00:00Z"),
      stage(250_003, "2026-11-19T01:00:00Z", "current"),
      event("terminal.context.prepared", 250_004, "2026-11-19T02:00:00Z"),
    ];
    const events = store(stored);
    const history = readHealthEventHistory(events, now);
    expect([history.stagesComplete, history.activityComplete]).toEqual([true, true]);
    expect(history.stops).toEqual({
      open: new Map(),
      longestClosed: {
        since: "2026-08-01T00:00:00Z",
        until: "2026-11-19T01:00:00Z",
        state: "attention_required",
        reason: null,
      },
      pending: [],
    });
    expect(history.activity.map((item) => item.type)).toEqual([
      "terminal.turn.observed",
      "terminal.context.prepared",
    ]);
    // One newest-first page reaches the window start; a forward-only store hits the scan bound.
    expect(events.backward).toHaveLength(1);
    const forward = readHealthEventHistory(store(stored, { newestFirst: false }), now);
    expect([forward.stagesComplete, forward.activityComplete]).toEqual([false, false]);
  });

  it("equals the forward read of a store whose activity is in time order", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const stored = [
      event("terminal.turn.observed", 1, "2026-11-01T00:00:00Z"),
      stage(2, "2026-11-02T00:00:00Z", "waiting_review"),
      event("terminal.turn.observed", 3, "2026-11-13T00:00:00Z"),
      event("repository.knowledge.convergence.recorded", 4, "2026-11-14T00:00:00Z", {
        obligationId: "a",
        state: "attention_required",
        failureCode: "blocked",
      }),
      event("context.injected", 5, "2026-11-18T00:00:00Z"),
      stage(6, "2026-11-19T00:00:00Z", "current"),
    ];
    const forward = readHealthEventHistory(store(stored, { newestFirst: false }), now);
    expect(readHealthEventHistory(store(stored), now)).toEqual(forward);
    // A new reason closes a stop and opens the next; the longer of the two is kept.
    expect(forward.stops).toEqual({
      open: new Map(),
      longestClosed: {
        since: "2026-11-02T00:00:00Z",
        until: "2026-11-14T00:00:00Z",
        state: "waiting_review",
        reason: null,
      },
      pending: [],
    });
    expect(forward.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-13T00:00:00Z",
      "2026-11-18T00:00:00Z",
    ]);
  });

  it("keeps stage history whole past the old 10,000 bound and judges each part alone", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const stages = Array.from({ length: 12_000 }, (_, index) =>
      event(STAGE, index + 2, "2026-11-01T00:00:00Z", {
        obligationId: `o${index >> 1}`,
        state: index % 2 ? "current" : "retry_scheduled",
      }),
    );
    const turns = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        event("terminal.turn.observed", 12_002 + index, "2026-11-19T00:00:00Z"),
      );
    const opened = stage(1, "2026-10-01T00:00:00Z", "attention_required");
    const whole = readHealthEventHistory(store([opened, ...stages, ...turns(3)]), now);
    expect([whole.stagesComplete, whole.activityComplete]).toEqual([true, true]);
    expect([...whole.stops.open.keys()]).toEqual(["a"]);
    expect(whole.activity).toHaveLength(3);
    // More window activity than the scan bound leaves Find partial, never the stop ledger.
    const busy = readHealthEventHistory(store([opened, ...stages, ...turns(250_001)]), now);
    expect([busy.stagesComplete, busy.activityComplete]).toEqual([true, false]);
    expect(busy.stops).toEqual(whole.stops);
  });
});

describe("incremental health history (ADR-0599)", () => {
  it("equals a full read while reading only the events after its last one", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const events = store([
      stage(1, "2026-09-01T00:00:00Z", "waiting_authority"),
      event("terminal.turn.observed", 2, "2026-11-19T00:00:00Z"),
      event("execution.stages.observed", 3, "2026-11-19T00:00:00Z"),
    ]);
    const key = "/repository/equal";
    expect(readHealthEventHistoryIncrementally(key, events, now)).toEqual(
      readHealthEventHistory(events, now),
    );
    events.stored.push(
      event("terminal.context.prepared", 4, "2026-11-19T12:00:00Z"),
      stage(5, "2026-11-19T13:00:00Z", "current"),
    );
    events.pages.length = 0;
    const incremental = readHealthEventHistoryIncrementally(key, events, now);
    // The cached read starts after the last typed event it saw, never at the start of the log.
    expect(events.pages[0]).toBe(2);
    expect(incremental).toEqual(readHealthEventHistory(events, now));
    expect(incremental.stops.open.size).toBe(0);
    expect(incremental.stops.longestClosed?.until).toBe("2026-11-19T13:00:00Z");
    expect(incremental.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-19T00:00:00Z",
      "2026-11-19T12:00:00Z",
    ]);
  });

  it("drops turn activity that aged out of the window since the previous read", () => {
    const events = store([
      stage(1, "2026-09-01T00:00:00Z", "waiting_review"),
      event("terminal.turn.observed", 2, "2026-11-10T00:00:00Z"),
    ]);
    const key = "/repository/window";
    const first = new Date("2026-11-11T00:00:00Z");
    const before = readHealthEventHistoryIncrementally(key, events, first);
    expect([before.stops.open.size, before.activity.length]).toEqual([1, 1]);
    const later = new Date(Date.parse("2026-11-10T00:00:00Z") + 9 * DAY);
    const history = readHealthEventHistoryIncrementally(key, events, later);
    expect(history).toEqual(readHealthEventHistory(events, later));
    expect(history.stops.open.get("a")?.since).toBe("2026-09-01T00:00:00Z");
    expect(history.activity).toEqual([]);
  });

  it("starts over when the last seen event is gone or moved", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const events = store([
      event("terminal.turn.observed", 1, "2026-11-19T00:00:00Z"),
      event("terminal.turn.observed", 2, "2026-11-19T01:00:00Z"),
    ]);
    const key = "/repository/replaced";
    readHealthEventHistoryIncrementally(key, events, now);
    // A replaced store reuses sequence numbers for different events.
    events.stored.splice(
      0,
      2,
      event("repository.knowledge.stage.recorded", 1, "2026-11-19T02:00:00Z"),
    );
    events.pages.length = 0;
    const history = readHealthEventHistoryIncrementally(key, events, now);
    expect(events.pages[0]).toBe(0);
    expect(history).toEqual(readHealthEventHistory(events, now));
  });

  it("folds a stage record dated after the read once the clock reaches it", () => {
    const events = store([
      stage(1, "2026-11-19T00:00:00Z", "waiting_review"),
      stage(2, "2026-11-21T00:00:00Z", "current"),
    ]);
    const key = "/repository/pending";
    const first = readHealthEventHistoryIncrementally(
      key,
      events,
      new Date("2026-11-20T00:00:00Z"),
    );
    expect([first.stops.open.size, first.stops.pending.length]).toEqual([1, 1]);
    const later = new Date("2026-11-22T00:00:00Z");
    const history = readHealthEventHistoryIncrementally(key, events, later);
    expect(history).toEqual(readHealthEventHistory(events, later));
    expect(history.stops.longestClosed?.until).toBe("2026-11-21T00:00:00Z");
    // The later fold leaves the history an earlier read returned as it was.
    expect([first.stops.open.size, first.stops.pending.length]).toEqual([1, 1]);
  });

  it("keeps no cache for a partial history", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const events = store(
      Array.from({ length: 250_001 }, (_, index) =>
        event("terminal.turn.observed", index + 1, "2026-11-19T00:00:00Z"),
      ),
    );
    const key = "/repository/partial";
    expect(readHealthEventHistoryIncrementally(key, events, now).activityComplete).toBe(false);
    events.pages.length = 0;
    readHealthEventHistoryIncrementally(key, events, now);
    expect(events.pages[0]).toBe(0);
  });
});
