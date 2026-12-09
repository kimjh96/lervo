import type { EventEnvelope } from "@lervo/schemas";
import type { ListEventsOptions } from "@lervo/storage-contract";
import { describe, expect, it } from "vitest";

import {
  readHealthEventHistory,
  readHealthEventHistoryIncrementally,
} from "../src/repository-health-events.js";

const DAY = 86_400_000;

function event(type: string, seq: number, occurredAt: string): EventEnvelope {
  return { eventId: `evt_${seq}`, type, seq, occurredAt, payload: {} } as unknown as EventEnvelope;
}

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
      event("repository.knowledge.stage.recorded", 1, "2026-08-01T00:00:00Z"),
      ...old,
      event("terminal.turn.observed", 250_002, "2026-11-19T00:00:00Z"),
      event("repository.knowledge.stage.recorded", 250_003, "2026-11-19T01:00:00Z"),
      event("terminal.context.prepared", 250_004, "2026-11-19T02:00:00Z"),
    ];
    const events = store(stored);
    const history = readHealthEventHistory(events, now);
    expect(history.complete).toBe(true);
    expect(history.events.map((item) => item.seq)).toEqual([1, 250_003]);
    expect(history.activity.map((item) => item.type)).toEqual([
      "terminal.turn.observed",
      "terminal.context.prepared",
    ]);
    // One newest-first page reaches the window start; a forward-only store hits the scan bound.
    expect(events.backward).toHaveLength(1);
    expect(readHealthEventHistory(store(stored, { newestFirst: false }), now).complete).toBe(false);
  });

  it("equals the forward read of a store whose activity is in time order", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const stored = [
      event("terminal.turn.observed", 1, "2026-11-01T00:00:00Z"),
      event("repository.knowledge.stage.recorded", 2, "2026-11-02T00:00:00Z"),
      event("terminal.turn.observed", 3, "2026-11-13T00:00:00Z"),
      event("repository.knowledge.convergence.recorded", 4, "2026-11-14T00:00:00Z"),
      event("context.injected", 5, "2026-11-18T00:00:00Z"),
      event("repository.knowledge.stage.recorded", 6, "2026-11-19T00:00:00Z"),
    ];
    const forward = readHealthEventHistory(store(stored, { newestFirst: false }), now);
    expect(readHealthEventHistory(store(stored), now)).toEqual(forward);
    expect(forward.events.map((item) => item.seq)).toEqual([2, 4, 6]);
    expect(forward.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-13T00:00:00Z",
      "2026-11-18T00:00:00Z",
    ]);
  });
});

describe("incremental health history (ADR-0599)", () => {
  it("equals a full read while reading only the events after its last one", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const events = store([
      event("repository.knowledge.stage.recorded", 1, "2026-09-01T00:00:00Z"),
      event("terminal.turn.observed", 2, "2026-11-19T00:00:00Z"),
      event("execution.stages.observed", 3, "2026-11-19T00:00:00Z"),
    ]);
    const key = "/repository/equal";
    expect(readHealthEventHistoryIncrementally(key, events, now)).toEqual(
      readHealthEventHistory(events, now),
    );
    events.stored.push(
      event("terminal.context.prepared", 4, "2026-11-19T12:00:00Z"),
      event("repository.knowledge.stage.recorded", 5, "2026-11-19T13:00:00Z"),
    );
    events.pages.length = 0;
    const incremental = readHealthEventHistoryIncrementally(key, events, now);
    // The cached read starts after the last typed event it saw, never at the start of the log.
    expect(events.pages[0]).toBe(2);
    expect(incremental).toEqual(readHealthEventHistory(events, now));
    expect(incremental.events.map((item) => item.seq)).toEqual([1, 5]);
    expect(incremental.activity.map((item) => item.occurredAt)).toEqual([
      "2026-11-19T00:00:00Z",
      "2026-11-19T12:00:00Z",
    ]);
  });

  it("drops turn activity that aged out of the window since the previous read", () => {
    const events = store([
      event("repository.knowledge.stage.recorded", 1, "2026-09-01T00:00:00Z"),
      event("terminal.turn.observed", 2, "2026-11-10T00:00:00Z"),
    ]);
    const key = "/repository/window";
    const first = new Date("2026-11-11T00:00:00Z");
    const before = readHealthEventHistoryIncrementally(key, events, first);
    expect([before.events.length, before.activity.length]).toEqual([1, 1]);
    const later = new Date(Date.parse("2026-11-10T00:00:00Z") + 9 * DAY);
    const history = readHealthEventHistoryIncrementally(key, events, later);
    expect(history).toEqual(readHealthEventHistory(events, later));
    expect(history.events.map((item) => item.type)).toEqual([
      "repository.knowledge.stage.recorded",
    ]);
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

  it("keeps no cache for a partial history", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    const events = store(
      Array.from({ length: 10_002 }, (_, index) =>
        event("repository.knowledge.stage.recorded", index + 1, "2026-11-19T00:00:00Z"),
      ),
    );
    const key = "/repository/partial";
    expect(readHealthEventHistoryIncrementally(key, events, now).complete).toBe(false);
    events.pages.length = 0;
    readHealthEventHistoryIncrementally(key, events, now);
    expect(events.pages[0]).toBe(0);
  });
});
