import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  foldPlanLedger,
  openPlanItems,
  planItemOpen,
  type PlanLedgerEvent,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { readPlanLedger, readPlanLedgerWithin } from "../src/plan-ledger-read.js";
import { keepWorkLedgerFold, WorkLedgerRead } from "../src/work-ledger-read.js";

interface Row {
  seq: number;
  eventId: string;
  eventHash: string;
  type: PlanLedgerEvent["type"];
  payload: PlanLedgerEvent["payload"];
}

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const item = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const at = (seq: number) => new Date(Date.parse("2026-12-18T00:00:00Z") + seq * 1000).toISOString();
const source = {
  origin: "agent_command",
  provider: null,
  sessionDigest: null,
  transcriptOffset: null,
};

function row(seq: number, event: PlanLedgerEvent): Row {
  return { seq, eventId: `evt_${seq}`, eventHash: `h_${seq}`, ...event } as Row;
}

/** Plan events as a store holds them: captures under earlier items, some moved, some closed. */
function planHistory(items: number): Row[] {
  const rows: Row[] = [];
  const add = (event: PlanLedgerEvent) => rows.push(row(rows.length + 1, event));
  for (let n = 1; n <= items; n += 1) {
    add({
      type: "plan.item.captured",
      payload: {
        itemId: item(n),
        parentId: n === 1 ? null : item(Math.floor(n / 2)),
        kind: "plan",
        title: `Item ${n}`,
        state: "open",
        source,
        occurredAt: at(rows.length + 1),
      } as never,
    });
    if (n % 3 === 0)
      add({
        type: "plan.item.closed",
        payload: {
          itemId: item(n - 1),
          state: "done",
          reason: "Merged.",
          evidence: [{ kind: "event", ref: `evt_${n}`, branch: null }],
          supersededBy: null,
          occurredAt: at(rows.length + 1),
        },
      });
    if (n % 7 === 0)
      add({
        type: "plan.item.updated",
        payload: {
          itemId: item(n),
          parentId: item(1),
          title: `Item ${n}, moved`,
          state: "in_progress",
          occurredAt: at(rows.length + 1),
        },
      });
  }
  return rows;
}

/** A fresh handle on a store holding `rows`, as each process opens one; records each page's size. */
function handle(data: string, rows: Row[], listed: number[]) {
  return {
    paths: { data } as never,
    events: {
      latest: () => (rows.length === 0 ? null : { seq: rows.at(-1)!.seq }),
      get: (eventId: string) => rows.find((each) => each.eventId === eventId) ?? null,
      // As the store does, a page holds only the types the read asks for.
      list: ({ afterSeq, limit, types }: { afterSeq: number; limit: number; types: string[] }) => {
        const page = rows
          .filter((each) => each.seq > afterSeq && types.includes(each.type))
          .slice(0, limit);
        listed.push(page.length);
        return page;
      },
    } as never,
  };
}

it("reads the plan from the fold another process kept, folding only the plan events since", () => {
  // Before, a process that had read nothing folded every plan event: 8,925 on the owner's store,
  // 0.5 to 1.8 s on 2026-12-18. The fold now keeps the plan items with the work records.
  const data = mkdtempSync(join(tmpdir(), "lervo-plan-kept-"));
  directories.push(data);
  const rows = planHistory(800);
  expect(rows.length).toBeGreaterThan(1_000);
  const kept = keepWorkLedgerFold(handle(data, rows, []), new WorkLedgerRead());
  expect(kept.fold).toBe("kept");

  const keptAt = rows.length;
  rows.push(
    row(keptAt + 1, {
      type: "plan.item.captured",
      payload: {
        itemId: item(801),
        parentId: item(400),
        kind: "plan",
        title: "Item 801",
        state: "open",
        source,
        occurredAt: at(keptAt + 1),
      } as never,
    }),
    row(keptAt + 2, {
      type: "plan.item.closed",
      payload: {
        itemId: item(400),
        state: "cancelled",
        reason: "Dropped.",
        evidence: [],
        supersededBy: null,
        occurredAt: at(keptAt + 2),
      },
    }),
  );
  const listed: number[] = [];
  const ledger = readPlanLedger(handle(data, rows, listed));
  expect(listed).toEqual([2]);

  const whole = foldPlanLedger(
    rows.map(({ type, payload }) => ({ type, payload }) as PlanLedgerEvent),
  );
  expect(ledger.items.get(item(801))).toEqual(whole.items.get(item(801)));
  expect(ledger.items.get(item(400))).toMatchObject({ state: "cancelled" });
  expect(openPlanItems(ledger)).toEqual([...whole.items.values()].filter(planItemOpen));
  expect([...ledger.items.values()]).toEqual([...whole.items.values()]);
});

it("stops a hook's plan read at its deadline and reads on from there at the next call", async () => {
  // With no fold beside the store, as after an install, the read folds every work event too
  // (15.7 to 23.0 s on a copy of the owner's store); a hook must not wait for it (ADR-0836).
  const data = mkdtempSync(join(tmpdir(), "lervo-plan-within-"));
  directories.push(data);
  const rows = planHistory(800);
  const listed: number[] = [];
  const store = handle(data, rows, listed);

  expect(await readPlanLedgerWithin(store, performance.now())).toBeNull();
  expect(listed).toEqual([500]);

  const ledger = await readPlanLedgerWithin(store, Number.POSITIVE_INFINITY);
  expect(listed.slice(1).reduce((sum, size) => sum + size, 0)).toBe(rows.length - 500);
  const whole = foldPlanLedger(
    rows.map(({ type, payload }) => ({ type, payload }) as PlanLedgerEvent),
  );
  expect([...ledger!.items.values()]).toEqual([...whole.items.values()]);
});
