import { expect, it } from "vitest";

import { readWorkLedger } from "../src/work-record-store.js";

/** A handle on a store that holds `count` events of other types, recording each listing. */
function handle(data: string, count: number, listed: number[]) {
  return {
    paths: { data } as never,
    events: {
      latest: () => ({ seq: count }),
      get: (eventId: string) => (eventId === "evt_kept" ? { seq: 40, eventHash: "h_kept" } : null),
      list: ({ afterSeq }: { afterSeq: number }) => {
        listed.push(afterSeq);
        return [];
      },
    } as never,
  };
}

it("reads only what is new through a fresh handle on a store it already read", () => {
  // Every hook opens its own handle. Before, each one folded the whole ledger again, which took
  // 1.1 to 1.5 s on every tool call in this repository on 2026-12-04.
  const listed: number[] = [];
  const data = `/stores/${Math.random().toString(16).slice(2)}/data`;
  const first = handle(data, 40, listed);
  first.events = {
    latest: () => ({ seq: 40 }),
    get: () => ({ seq: 40, eventHash: "h_kept" }),
    list: ({ afterSeq }: { afterSeq: number }) => {
      listed.push(afterSeq);
      return afterSeq === 0
        ? [
            {
              seq: 40,
              eventId: "evt_kept",
              eventHash: "h_kept",
              type: "plan.work.backed",
              payload: {},
            },
          ]
        : [];
    },
  } as never;
  readWorkLedger(first);
  readWorkLedger(handle(data, 40, listed));
  expect(listed).toEqual([0, 40]);
});

it("keeps the reads of two stores apart", () => {
  const listed: number[] = [];
  readWorkLedger(handle(`/stores/${Math.random()}/a`, 10, listed));
  readWorkLedger(handle(`/stores/${Math.random()}/b`, 10, listed));
  expect(listed).toEqual([0, 0]);
});

it("reads everything again from a store recreated at the same place", () => {
  // A store removed and made again under the same directory may pass the old head before the next
  // read; its own events must not fold onto the ledger of the store it replaced.
  const listed: number[] = [];
  const data = `/stores/${Math.random().toString(16).slice(2)}/data`;
  const first = handle(data, 40, listed);
  first.events = {
    latest: () => ({ seq: 40 }),
    get: () => ({ seq: 40, eventHash: "h_kept" }),
    list: ({ afterSeq }: { afterSeq: number }) => {
      listed.push(afterSeq);
      return afterSeq === 0
        ? [
            {
              seq: 40,
              eventId: "evt_old",
              eventHash: "h_kept",
              type: "plan.work.backed",
              payload: {},
            },
          ]
        : [];
    },
  } as never;
  readWorkLedger(first);
  const recreated = handle(data, 45, listed);
  recreated.events = { ...(recreated.events as object), get: () => null } as never;
  readWorkLedger(recreated);
  expect(listed).toEqual([0, 0]);
});

it("reads everything again when the same event sits on another history", () => {
  // A work event's ID comes from its type and payload alone; only its hash chains what came before.
  const listed: number[] = [];
  const data = `/stores/${Math.random().toString(16).slice(2)}/data`;
  const first = handle(data, 40, listed);
  first.events = {
    latest: () => ({ seq: 40 }),
    get: () => ({ seq: 40, eventHash: "h_kept" }),
    list: ({ afterSeq }: { afterSeq: number }) => {
      listed.push(afterSeq);
      return afterSeq === 0
        ? [
            {
              seq: 40,
              eventId: "evt_same",
              eventHash: "h_kept",
              type: "plan.work.backed",
              payload: {},
            },
          ]
        : [];
    },
  } as never;
  readWorkLedger(first);
  const other = handle(data, 40, listed);
  other.events = {
    ...(other.events as object),
    get: () => ({ seq: 40, eventHash: "h_other" }),
  } as never;
  readWorkLedger(other);
  expect(listed).toEqual([0, 0]);
});
