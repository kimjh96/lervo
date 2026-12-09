import { expect, it } from "vitest";

import { readWorkLedger, readWorkLedgerWithin, WorkLedgerRead } from "../src/work-record-store.js";

const PAGE = 500;

/**
 * A handle on a store of `count` work events, one session's named steps each, so the folded
 * ledger shows how many it read. `listed` records each listing's start, and anything else the test
 * notes in between.
 */
function store(count: number, listed: (number | string)[]) {
  const event = (seq: number) => ({
    seq,
    eventId: `evt_${seq}`,
    eventHash: `h_${seq}`,
    type: "plan.work.next",
    payload: {
      agentId: "agt_juno",
      workspaceId: "wsp_room",
      next: [],
      itemId: null,
      providerSessionDigest: `sha256:${seq}`,
      occurredAt: "2026-12-09T00:00:00.000Z",
    },
  });
  return {
    paths: { data: `/stores/${Math.random().toString(16).slice(2)}/data` } as never,
    events: {
      latest: () => ({ seq: count }),
      get: (eventId: string) => {
        const seq = Number(eventId.slice("evt_".length));
        return { seq, eventHash: `h_${seq}` };
      },
      list: ({ afterSeq }: { afterSeq: number }) => {
        listed.push(afterSeq);
        const last = Math.min(afterSeq + PAGE, count);
        return Array.from({ length: Math.max(0, last - afterSeq) }, (_, i) =>
          event(afterSeq + i + 1),
        );
      },
    } as never,
  };
}

it("stops at its deadline on a page's edge, and the next read goes on from there (pli_c65a9dd1)", async () => {
  // On 2026-12-08 a fresh context server lane folded 31,682 work events in one synchronous read
  // that ran 17 to 40 s on a contended host: the hook's 500 ms budget could not cut it short, and
  // the server's watchdog, held with it, replaced the server once the run limit had passed.
  const listed: (number | string)[] = [];
  const storage = store(1_200, listed);
  expect(await readWorkLedgerWithin(storage, performance.now() - 1)).toBeNull();
  expect(listed).toEqual([0]);
  const ledger = await readWorkLedgerWithin(storage, Number.POSITIVE_INFINITY);
  expect(listed).toEqual([0, 500, 1_000]);
  expect(ledger?.nextNamed.size).toBe(1_200);
  // What the reads folded together is what one read of the whole history folds.
  expect(readWorkLedger(storage, new WorkLedgerRead()).nextNamed).toEqual(ledger?.nextNamed);
});

it("gives the event loop back between pages", async () => {
  const listed: (number | string)[] = [];
  const storage = store(1_200, listed);
  setImmediate(() => listed.push("other work"));
  await readWorkLedgerWithin(storage, Number.POSITIVE_INFINITY);
  expect(listed).toEqual([0, "other work", 500, 1_000]);
});

it("shares one store's progress between reads that run at once", async () => {
  // Two hooks of one lane may both find the store unread; neither folds a page the other did.
  const listed: (number | string)[] = [];
  const storage = store(1_200, listed);
  const [first, second] = await Promise.all([
    readWorkLedgerWithin(storage, Number.POSITIVE_INFINITY),
    readWorkLedgerWithin(storage, Number.POSITIVE_INFINITY),
  ]);
  // The second only looks past the end the first reached.
  expect(listed).toEqual([0, 500, 1_000, 1_200]);
  expect(first?.nextNamed.size).toBe(1_200);
  expect(second).toBe(first);
});
