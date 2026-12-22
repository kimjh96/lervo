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
      closed: [
        {
          since: "2026-08-01T00:00:00Z",
          until: "2026-11-19T01:00:00Z",
          state: "attention_required",
          reason: null,
        },
      ],
      pending: [],
    });
    expect(history.activity.map((item) => item.type)).toEqual([
      "terminal.turn.observed",
      "terminal.context.prepared",
    ]);
    // The second newest-first page is all older and ends the read; a forward-only store hits the bound.
    expect(events.backward).toHaveLength(2);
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
    // A new reason closes a stop and opens the next; both closed inside the window.
    expect(forward.stops).toEqual({
      open: new Map(),
      closed: [
        {
          since: "2026-11-02T00:00:00Z",
          until: "2026-11-14T00:00:00Z",
          state: "waiting_review",
          reason: null,
        },
        {
          since: "2026-11-14T00:00:00Z",
          until: "2026-11-19T00:00:00Z",
          state: "attention_required",
          reason: "blocked",
        },
      ],
      pending: [],
    });
    expect(forward.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-13T00:00:00Z",
      "2026-11-18T00:00:00Z",
    ]);
  });

  // Orin on #1623: a turn recorded late, dated just before the window, ended the read and hid the
  // turn before it that had shown the stop.
  it("reads past a record dated before the window that was stored late", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const stored = [
      event("terminal.context.prepared", 1, "2026-11-12T02:00:00Z"),
      ...Array.from({ length: 999 }, (_, index) =>
        event("terminal.turn.observed", index + 2, "2026-11-11T23:00:00Z"),
      ),
      event("terminal.turn.observed", 1_001, "2026-11-13T00:00:00Z"),
    ];
    const history = readHealthEventHistory(store(stored), now);
    expect(history).toEqual(readHealthEventHistory(store(stored, { newestFirst: false }), now));
    expect(history.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-12T02:00:00Z",
      "2026-11-13T00:00:00Z",
    ]);
  });

  it("calls a window whole just under the bound and partial at it, with older records before it", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const older = Array.from({ length: 2_000 }, (_, index) =>
      event("terminal.turn.observed", index + 1, "2026-09-01T00:00:00Z"),
    );
    const read = (count: number) => {
      const turns = Array.from({ length: count }, (_, index) =>
        event("terminal.turn.observed", 2_001 + index, "2026-11-19T00:00:00Z"),
      );
      const history = readHealthEventHistory(store([...older, ...turns]), now);
      return [history.activityComplete, history.activity.length];
    };
    expect(read(249_999)).toEqual([true, 249_999]);
    expect(read(250_000)).toEqual([false, 250_000]);
  }, 60_000);

  // Orin on #1623: every page holds one record of the window, so the read ends at its scan bound with
  // far fewer kept records than the bound; only what the backward read says can call it partial.
  it("calls a window partial when the scan bound ends the read before the window's start", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const stored = Array.from({ length: 252_000 }, (_, index) =>
      event(
        "terminal.turn.observed",
        index + 1,
        index % 1_000 === 0 ? "2026-11-19T00:00:00Z" : "2026-09-01T00:00:00Z",
      ),
    );
    const history = readHealthEventHistory(store(stored), now);
    expect([history.activityComplete, history.activity.length]).toEqual([false, 251]);
    expect(history.stagesComplete).toBe(true);
  }, 60_000);

  it("calls the ledger partial when a full read reaches the bound on stage records", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const read = (count: number) => {
      const stages = Array.from({ length: count }, (_, index) =>
        stage(index + 1, "2026-11-19T00:00:00Z", "waiting_review"),
      );
      const turn = event("terminal.turn.observed", count + 1, "2026-11-19T01:00:00Z");
      const history = readHealthEventHistory(store([...stages, turn]), now);
      return [history.stagesComplete, history.activityComplete];
    };
    expect(read(249_999)).toEqual([true, true]);
    expect(read(250_000)).toEqual([false, true]);
  }, 60_000);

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
    expect(incremental.stops.closed.at(-1)?.until).toBe("2026-11-19T13:00:00Z");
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
    expect(history.stops.closed.at(-1)?.until).toBe("2026-11-21T00:00:00Z");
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

  it("drops a stop that closed before the window and keeps the ledger an earlier read returned", () => {
    const events = store([
      stage(1, "2026-11-01T00:00:00Z", "waiting_review"),
      stage(2, "2026-11-10T00:00:00Z", "current"),
    ]);
    const key = "/repository/closed-window";
    const first = readHealthEventHistoryIncrementally(
      key,
      events,
      new Date("2026-11-11T00:00:00Z"),
    );
    expect(first.stops.closed).toHaveLength(1);
    events.stored.push(
      stage(3, "2026-11-18T12:00:00Z", "waiting_review"),
      stage(4, "2026-11-18T13:00:00Z", "current"),
    );
    const later = new Date("2026-11-19T00:00:00Z");
    const history = readHealthEventHistoryIncrementally(key, events, later);
    expect(history).toEqual(readHealthEventHistory(events, later));
    expect(history.stops.closed.map((stop) => stop.since)).toEqual(["2026-11-18T12:00:00Z"]);
    expect(first.stops.closed.map((stop) => stop.since)).toEqual(["2026-11-01T00:00:00Z"]);
  });

  // Orin on #1623: resumed reads kept 300,000 turns and called them whole, where a full read stops
  // at 250,000 and says partial.
  it("bounds the activity resumed reads add up to as a full read bounds it", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const turns = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, index) =>
        event("terminal.turn.observed", from + index + 1, "2026-11-19T00:00:00Z"),
      );
    const key = "/repository/bound";
    const events = store(turns(0, 150_000));
    readHealthEventHistoryIncrementally(key, events, now);
    const grow = (to: number) => {
      for (const turn of turns(events.stored.length, to)) events.stored.push(turn);
      events.pages.length = 0;
      const history = readHealthEventHistoryIncrementally(key, events, now);
      const full = readHealthEventHistory(events, now);
      expect(history.activityComplete).toBe(full.activityComplete);
      expect(history.activity.length).toBe(full.activity.length);
      return history;
    };
    expect(grow(249_999).activityComplete).toBe(true);
    // Read from where the last read stopped, one more turn reaches the bound.
    const bounded = grow(250_000);
    expect(events.pages[0]).toBe(249_999);
    expect([bounded.stagesComplete, bounded.activityComplete]).toEqual([true, false]);
    expect(grow(250_001).activity).toHaveLength(250_000);
    // A cached read that passes the bound in one step keeps no more than a full read does.
    const jump = "/repository/bound-jump";
    readHealthEventHistoryIncrementally(jump, store(turns(0, 249_000)), now);
    events.pages.length = 0;
    const jumped = readHealthEventHistoryIncrementally(jump, events, now);
    expect(events.pages[0]).toBe(249_000);
    expect([jumped.activityComplete, jumped.activity.length]).toEqual([false, 250_000]);
  }, 60_000);

  it("calls the ledger partial once resumed reads close as many stops as the bound", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const key = "/repository/closed-bound";
    const events = store([]);
    const close = (stops: number) => {
      for (let index = 0; index < stops; index += 1) {
        const seq = events.stored.length + 1;
        events.stored.push(
          stage(seq, "2026-11-19T00:00:00Z", "waiting_review"),
          stage(seq + 1, "2026-11-19T01:00:00Z", "current"),
        );
      }
      return readHealthEventHistoryIncrementally(key, events, now).stagesComplete;
    };
    expect([close(120_000), close(120_000), close(9_999), close(1)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
  }, 60_000);
});
