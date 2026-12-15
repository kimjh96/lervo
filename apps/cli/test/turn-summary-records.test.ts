import type { EventEnvelope } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { readSessionTurnRecords, readTurnDeliveries } from "../src/turn-summary-records.js";

const SESSION = "run_unmanaged_session";
const HOSTED = "run_hosted_workspace";
const OTHER = "run_unmanaged_other";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Stored {
  readonly seq: number;
  readonly eventId: string;
  readonly runId: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly payload: Record<string, unknown>;
}

/** A store that answers `list` as the SQLite store does, and counts the records it hands out. */
function store() {
  const events: Stored[] = [];
  let read = 0;
  return {
    append(runId: string, type: string, atMs: number, payload: Record<string, unknown> = {}) {
      const seq = events.length + 1;
      const event = {
        seq,
        eventId: `evt_${seq}`,
        runId,
        type,
        occurredAt: new Date(atMs).toISOString(),
        payload,
      };
      events.push(event);
      return event;
    },
    get read() {
      return read;
    },
    reader: {
      latestSeq: () => events.length,
      list(options: {
        runId?: string;
        types?: readonly string[];
        afterSeq?: number;
        limit?: number;
      }) {
        const page = events
          .filter(
            (event) =>
              event.seq > (options.afterSeq ?? 0) &&
              (options.runId === undefined || event.runId === options.runId) &&
              (options.types === undefined || options.types.includes(event.type)),
          )
          .slice(0, options.limit ?? 100);
        read += page.length;
        return page as unknown as EventEnvelope[];
      },
    },
  };
}

/** One turn of the session at `atMs`: its context, a selection, another record, and its end. */
function turn(target: ReturnType<typeof store>, atMs: number, observe = true) {
  const context = target.append(SESSION, "terminal.context.prepared", atMs);
  target.append(SESSION, "context.selected", atMs + 1_000, { contextEventId: context.eventId });
  target.append(SESSION, "execution.stages.observed", atMs + 2_000);
  target.append(OTHER, "terminal.context.prepared", atMs + 2_500);
  target.append(HOSTED, "resource.usage.recorded", atMs + 3_000);
  if (!observe) return context;
  const observed = target.append(SESSION, "terminal.turn.observed", atMs + 4_000, {
    contextEventId: context.eventId,
  });
  target.append(SESSION, "repository.change.completed", atMs + 4_000, {
    sourceEventId: observed.eventId,
  });
  return context;
}

const ids = (events: readonly { eventId: string }[]) => events.map((event) => event.eventId);

describe("records a turn summary reads", () => {
  it("reads the records of the asked turns, not the session's or the repository's history", () => {
    const target = store();
    const contexts = Array.from({ length: 2_000 }, (_, index) => turn(target, index * MINUTE));
    const span = { sinceMs: 1_000 * MINUTE - 5_000, untilMs: 1_002 * MINUTE - 5_000 };
    const records = readSessionTurnRecords(
      target.reader,
      { session: SESSION, usage: HOSTED },
      span,
    );

    const asked = records.session.filter((event) => event.type === "terminal.context.prepared");
    // The session's first context comes along: it tells whether the span opens the session.
    expect(asked[0]!.eventId).toBe(contexts[0]!.eventId);
    // Past it, only the contexts within the recording-order margin around the span come along.
    expect(ids(asked.slice(1))).toEqual(ids(contexts.slice(998, 1_004)));
    expect(records.session.map((event) => event.type)).not.toContain("execution.stages.observed");
    expect(records.changes.length).toBeGreaterThanOrEqual(2);
    expect(records.usage.every((event) => event.type === "resource.usage.recorded")).toBe(true);
    expect(records.usage.length).toBeGreaterThanOrEqual(2);
    expect(records.usage.length).toBeLessThan(10);
    // 14,000 records: the read is the halving probes and a page or two past the span.
    expect(target.read).toBeLessThan(1_500);
  });

  it("finds an observation and its change appended after later turns' contexts", () => {
    const target = store();
    for (let index = 0; index < 300; index += 1) turn(target, index * MINUTE);
    const late = turn(target, 300 * MINUTE, false);
    for (let index = 301; index < 320; index += 1) turn(target, index * MINUTE);
    const observed = target.append(SESSION, "terminal.turn.observed", 320 * MINUTE, {
      contextEventId: late.eventId,
    });
    const change = target.append(SESSION, "repository.change.completed", 320 * MINUTE, {
      sourceEventId: observed.eventId,
    });
    for (let index = 321; index < 600; index += 1) turn(target, index * MINUTE);

    const records = readSessionTurnRecords(
      target.reader,
      { session: SESSION, usage: HOSTED },
      { sinceMs: 300 * MINUTE - 5_000, untilMs: 301 * MINUTE - 5_000 },
    );

    expect(ids(records.session)).toContain(observed.eventId);
    expect(ids(records.changes)).toContain(change.eventId);
    // The read stops one record past that observation, not at the run's end.
    expect(records.session.at(-1)!.seq).toBeLessThan(observed.seq + 10);
  });

  it("reads the run to its end for a context that is never observed", () => {
    const target = store();
    for (let index = 0; index < 50; index += 1) turn(target, index * MINUTE);
    turn(target, 50 * MINUTE, false);
    const last = turn(target, 99 * MINUTE);

    const records = readSessionTurnRecords(
      target.reader,
      { session: SESSION, usage: HOSTED },
      { sinceMs: 50 * MINUTE - 5_000, untilMs: 51 * MINUTE - 5_000 },
    );

    expect(records.session.some((event) => event.seq > last.seq)).toBe(true);
  });

  it("reads to the newest records when the last asked turn has no end", () => {
    const target = store();
    for (let index = 0; index < 100; index += 1) turn(target, index * MINUTE);
    const newest = target.append(HOSTED, "resource.usage.recorded", 200 * MINUTE);

    const records = readSessionTurnRecords(
      target.reader,
      { session: SESSION, usage: HOSTED },
      { sinceMs: 98 * MINUTE - 5_000 },
    );

    expect(ids(records.usage)).toContain(newest.eventId);
  });

  it("reads nothing past the first context when the session has none in the span", () => {
    const target = store();
    for (let index = 0; index < 10; index += 1) turn(target, index * MINUTE);

    const records = readSessionTurnRecords(
      target.reader,
      { session: SESSION, usage: HOSTED },
      { sinceMs: 50 * MINUTE, untilMs: 60 * MINUTE },
    );

    expect(records.usage).toEqual([]);
    expect(
      records.session.filter((event) => event.type === "terminal.context.prepared"),
    ).toHaveLength(1);
  });
});

describe("deliveries a turn summary reads", () => {
  const session = `sha256:${"a".repeat(64)}`;
  const other = `sha256:${"b".repeat(64)}`;

  it("reads the span's deliveries and their observations up to a day later", () => {
    const target = store();
    const deliver = (atMs: number, sessionDigest: string) =>
      target.append(`run_${atMs}`, "knowledge.delivery.recorded", atMs, {
        sessionDigest,
        turnDigest: `turn_${atMs}`,
      });
    for (let index = 0; index < 2_000; index += 1) deliver(index * MINUTE, other);
    const before = deliver(2_000 * MINUTE - 10 * MINUTE, session);
    const asked = deliver(2_000 * MINUTE, session);
    const after = deliver(2_000 * MINUTE + 10 * MINUTE, session);
    for (let index = 2_011; index < 2_400; index += 1) deliver(index * MINUTE, other);
    const observedSoon = target.append("run_seen", "knowledge.delivery.observed", 2_401 * MINUTE, {
      sessionDigest: session,
      turnDigest: asked.payload.turnDigest,
    });
    for (let index = 0; index < 40; index += 1)
      target.append("run_seen", "knowledge.delivery.observed", 2_000 * MINUTE + index * HOUR, {
        sessionDigest: other,
      });
    const observedLate = target.append(
      "run_seen",
      "knowledge.delivery.observed",
      2_000 * MINUTE + 30 * HOUR,
      { sessionDigest: session, turnDigest: asked.payload.turnDigest },
    );

    const deliveries = readTurnDeliveries(target.reader, session, {
      sinceMs: 2_000 * MINUTE - 5_000,
      untilMs: 2_001 * MINUTE,
    });

    expect(ids(deliveries.recorded)).toEqual([asked.eventId]);
    expect(ids(deliveries.recorded)).not.toContain(before.eventId);
    expect(ids(deliveries.recorded)).not.toContain(after.eventId);
    expect(ids(deliveries.observed)).toEqual([observedSoon.eventId]);
    expect(ids(deliveries.observed)).not.toContain(observedLate.eventId);
    expect(target.read).toBeLessThan(600);
  });
});
