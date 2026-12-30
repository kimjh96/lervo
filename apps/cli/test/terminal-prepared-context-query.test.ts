import { expect, it, vi } from "vitest";
import type { ListEventsOptions, ListNewestEventsOptions } from "@lervo/storage-contract";

import { findLatestPreparedContext } from "../src/terminal-prepared-context-query.js";

const coordinates = {
  runId: "run_unmanaged_one",
  sessionId: "ses_unmanaged_one",
  providerSessionDigest: `sha256:${"a".repeat(64)}`,
  providerTurnDigest: null,
};

const preparedAt = (seq: number) => new Date(Date.UTC(2026, 11, 30, 0, 0, 0, seq)).toISOString();

function prepared(seq: number, sessionDigest = coordinates.providerSessionDigest) {
  return {
    eventId: `evt_${String(seq).padStart(32, "0")}`,
    seq,
    runId: coordinates.runId,
    type: "terminal.context.prepared",
    occurredAt: preparedAt(seq),
    actor: { kind: "provider", provider: "claude" },
    payload: { providerSessionDigest: sessionDigest },
  };
}

/** A store that honors the run, types, bound, and limit, recording each page request. */
function store(events: ReturnType<typeof prepared>[]) {
  const matching = (options: ListEventsOptions) =>
    events.filter(
      (event) =>
        event.seq > (options.afterSeq ?? 0) &&
        (options.runId === undefined || event.runId === options.runId) &&
        (options.types === undefined || options.types.includes(event.type)),
    );
  const list = vi.fn((options: ListEventsOptions) =>
    matching(options).slice(0, options.limit ?? 100),
  );
  const listNewestFirst = vi.fn(({ beforeSeq, limit, ...options }: ListNewestEventsOptions) =>
    matching(options)
      .filter((event) => event.seq < (beforeSeq ?? Number.MAX_SAFE_INTEGER))
      .reverse()
      .slice(0, limit ?? 100),
  );
  return { list, listNewestFirst };
}

it("reads only the run's latest prepared context, however many the session has", () => {
  const events = Array.from({ length: 50 }, (_, index) => prepared(index + 1));
  const fake = store(events);
  expect(findLatestPreparedContext(fake as never, coordinates, "claude")?.seq).toBe(50);
  expect(fake.listNewestFirst.mock.calls).toEqual([
    [{ runId: coordinates.runId, types: ["terminal.context.prepared"], limit: 1 }],
  ]);
  expect(fake.list).not.toHaveBeenCalled();
});

it("reads past later contexts of another session, and finds none when none matches", () => {
  const other = `sha256:${"b".repeat(64)}`;
  const events = [
    prepared(1),
    prepared(2),
    ...Array.from({ length: 150 }, (_, index) => prepared(index + 3, other)),
  ];
  const fake = store(events);
  expect(findLatestPreparedContext(fake as never, coordinates, "claude")?.seq).toBe(2);
  expect(fake.listNewestFirst.mock.calls.map(([options]) => options.beforeSeq)).toEqual([
    undefined,
    152,
    52,
  ]);
  expect(findLatestPreparedContext(fake as never, coordinates, "codex")).toBeNull();
});

it("gives the same answer from a store that only reads forward", () => {
  const events = [prepared(1), prepared(2), prepared(3, `sha256:${"b".repeat(64)}`)];
  const { list } = store(events);
  expect(findLatestPreparedContext({ list } as never, coordinates, "claude")?.seq).toBe(2);
});

it.each([
  ["newest first", (fake: ReturnType<typeof store>) => fake],
  ["only forward", ({ list }: ReturnType<typeof store>) => ({ list })],
])("passes over a prompt recorded after the time given, read %s", (_name, reading) => {
  const events = [1, 2, 3].map((seq) => prepared(seq));
  const found = (at: string) =>
    findLatestPreparedContext(reading(store(events)) as never, coordinates, "claude", new Date(at));
  expect(found(preparedAt(2))?.seq).toBe(2);
  expect(found(preparedAt(3))?.seq).toBe(3);
  expect(found(preparedAt(0))).toBeNull();
});
