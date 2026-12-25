import { expect, it } from "vitest";

import { readPlanLedger } from "../src/plan-ledger-read.js";

interface Row {
  seq: number;
  eventId: string;
  eventHash: string;
  type: string;
  payload: Record<string, unknown>;
}

const source = {
  origin: "agent_command",
  provider: null,
  sessionDigest: null,
  transcriptOffset: null,
};

function captured(seq: number, itemId: string, parentId: string | null = null): Row {
  return {
    seq,
    eventId: `evt_${seq}`,
    eventHash: `h_${seq}`,
    type: "plan.item.captured",
    payload: {
      itemId,
      parentId,
      kind: "plan",
      title: `Item ${itemId}`,
      state: "open",
      source,
      occurredAt: `2026-12-18T00:00:${String(seq).padStart(2, "0")}Z`,
    },
  };
}

function closed(seq: number, itemId: string): Row {
  return {
    seq,
    eventId: `evt_${seq}`,
    eventHash: `h_${seq}`,
    type: "plan.item.closed",
    payload: {
      itemId,
      state: "done",
      reason: "Merged.",
      evidence: [],
      supersededBy: null,
      occurredAt: `2026-12-18T00:01:${String(seq).padStart(2, "0")}Z`,
    },
  };
}

/** A fresh handle on a store holding `rows`, as each hook opens one; records the rows it lists. */
function handle(data: string, rows: Row[], listed: number[]) {
  return {
    paths: { data } as never,
    events: {
      latest: () => (rows.length === 0 ? null : { seq: rows.at(-1)!.seq }),
      get: (eventId: string) => rows.find((row) => row.eventId === eventId) ?? null,
      list: ({ afterSeq, limit }: { afterSeq: number; limit: number }) => {
        const page = rows.filter((row) => row.seq > afterSeq).slice(0, limit);
        listed.push(page.length);
        return page;
      },
    } as never,
  };
}

const store = () => `/stores/${Math.random().toString(16).slice(2)}/data`;
const item = (id: string) => `pli_${id.padStart(24, "0")}`;

it("folds only the plan events written since through a fresh handle on a store it already read", () => {
  // The memory a tool hook delivers checks its plan anchors against this ledger. Before, every
  // hook folded all 8,900 plan events again, about 1.4 s of each served tool hook on 2026-12-18.
  const data = store();
  const rows = [captured(1, item("a")), captured(2, item("b"))];
  const listed: number[] = [];
  expect(readPlanLedger(handle(data, rows, listed)).items.size).toBe(2);
  rows.push(closed(3, item("a")));
  const ledger = readPlanLedger(handle(data, rows, listed));
  expect(ledger.items.get(item("a"))!.state).toBe("done");
  expect(ledger.items.get(item("b"))!.state).toBe("open");
  expect(listed).toEqual([2, 1]);
});

it("gives the same ledger again while no plan event arrived", () => {
  const data = store();
  const rows = [captured(1, item("a"))];
  const first = readPlanLedger(handle(data, rows, []));
  expect(readPlanLedger(handle(data, rows, []))).toBe(first);
  expect(Object.isFrozen(first.items.get(item("a")))).toBe(true);
});

it("finds a parent captured in a later read than its child", () => {
  // The fold kept between reads has unchecked parents; only the ledger made from it moves a
  // missing parent to the root, so the parent that arrives later is found then.
  const data = store();
  const rows = [captured(1, item("c"), item("p"))];
  expect(readPlanLedger(handle(data, rows, [])).items.get(item("c"))!.parentId).toBeNull();
  rows.push(captured(2, item("p")));
  expect(readPlanLedger(handle(data, rows, [])).items.get(item("c"))!.parentId).toBe(item("p"));
});

it("reads everything again from a store recreated at the same place", () => {
  const data = store();
  readPlanLedger(handle(data, [captured(1, item("a")), captured(2, item("b"))], []));
  const listed: number[] = [];
  const recreated = [captured(1, item("x")), { ...captured(2, item("y")), eventHash: "h_other" }];
  const ledger = readPlanLedger(handle(data, recreated, listed));
  expect([...ledger.items.keys()]).toEqual([item("x"), item("y")]);
  expect(listed).toEqual([2]);
});
