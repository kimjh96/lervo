import { describe, expect, it } from "vitest";

import { foldPlanLedger, openPlanItems, planLedgerOf } from "../src/plan-ledger-items.js";
import {
  foldPlanItem,
  planItemId,
  planItemOpen,
  planLedgerLines,
  type PlanLedgerEvent,
} from "../src/plan-ledger.js";
import { PLAN_ITEM_SHAPE } from "../src/work-ledger-kept.js";
import { LayeredMap } from "../src/work-ledger-layers.js";

const source = {
  origin: "agent_command" as const,
  provider: null,
  sessionDigest: null,
  transcriptOffset: null,
};
const capture = (itemId: string, parentId: string | null, at: string): PlanLedgerEvent => ({
  type: "plan.item.captured",
  payload: { itemId, parentId, kind: "plan", title: itemId, state: "open", source, occurredAt: at },
});

describe("plan ledger fold (ADR-0563)", () => {
  const a = planItemId("a");
  const b = planItemId("b");
  const c = planItemId("c");

  it("never reopens or changes a closed item, whatever arrives later", () => {
    const ledger = foldPlanLedger([
      capture(a, null, "2026-11-22T00:00:00Z"),
      {
        type: "plan.item.closed",
        payload: {
          itemId: a,
          state: "cancelled",
          reason: "Withdrawn",
          evidence: [],
          supersededBy: null,
          occurredAt: "2026-11-22T00:01:00Z",
        },
      },
      {
        type: "plan.item.updated",
        payload: {
          itemId: a,
          parentId: null,
          title: "Reopened",
          state: "open",
          occurredAt: "2026-11-22T00:02:00Z",
        },
      },
      capture(a, null, "2026-11-22T00:03:00Z"),
    ]);
    expect(ledger.items.get(a)).toMatchObject({
      state: "cancelled",
      title: a,
      closed: { reason: "Withdrawn" },
    });
  });

  it("breaks a parent cycle at the earlier item and clears a missing parent", () => {
    const ledger = foldPlanLedger([
      capture(a, b, "2026-11-22T00:00:00Z"),
      capture(b, a, "2026-11-22T00:00:01Z"),
      capture(c, planItemId("missing"), "2026-11-22T00:00:02Z"),
    ]);
    expect([...ledger.items.values()].map((item) => item.parentId)).toEqual([null, a, null]);
  });

  it("breaks a cycle captured at one time at the smaller item id only", () => {
    const at = "2026-11-22T00:00:00Z";
    for (const events of [
      [capture(a, b, at), capture(b, a, at)],
      [capture(b, a, at), capture(a, b, at)],
    ]) {
      const items = foldPlanLedger(events).items;
      const [first, second] = [a, b].sort();
      expect(items.get(first!)!.parentId).toBeNull();
      expect(items.get(second!)!.parentId).toBe(first);
    }
  });

  it("lists open items with the closed ancestors that hold them", () => {
    const ledger = foldPlanLedger([
      capture(a, null, "2026-11-22T00:00:00Z"),
      capture(b, a, "2026-11-22T00:00:01Z"),
      capture(c, null, "2026-11-22T00:00:02Z"),
      {
        type: "plan.item.closed",
        payload: {
          itemId: a,
          state: "cancelled",
          reason: "Split",
          evidence: [],
          supersededBy: null,
          occurredAt: "2026-11-22T00:00:03Z",
        },
      },
      {
        type: "plan.item.closed",
        payload: {
          itemId: c,
          state: "cancelled",
          reason: "Dropped",
          evidence: [],
          supersededBy: null,
          occurredAt: "2026-11-22T00:00:04Z",
        },
      },
    ]);
    expect(
      planLedgerLines(ledger, { open: true }).map(({ item, depth }) => [item.itemId, depth]),
    ).toEqual([
      [a, 0],
      [b, 1],
    ]);
    expect(planLedgerLines(ledger)).toHaveLength(3);
  });

  it("decides each parent from its own ancestors, whichever item is read first", () => {
    // t points into the cycle a <-> b and was captured before it; d's parent c has a missing one.
    const t = planItemId("t");
    const d = planItemId("d");
    const events = [
      capture(t, a, "2026-11-22T00:00:00Z"),
      capture(a, b, "2026-11-22T00:00:01Z"),
      capture(b, a, "2026-11-22T00:00:02Z"),
      capture(c, planItemId("missing"), "2026-11-22T00:00:03Z"),
      capture(d, c, "2026-11-22T00:00:04Z"),
    ];
    const parents = { [t]: a, [a]: null, [b]: a, [c]: null, [d]: c };
    const whole = foldPlanLedger(events);
    expect(Object.fromEntries([...whole.items].map(([id, item]) => [id, item.parentId]))).toEqual(
      parents,
    );
    for (const first of [d, b, t]) {
      const ledger = foldPlanLedger(events);
      expect(ledger.items.get(first)!.parentId).toBe(parents[first]);
      expect([...ledger.items.values()]).toEqual([...whole.items.values()]);
    }
  });

  it("gives the open items from the kept index as a whole read filters them", () => {
    const ledger = foldPlanLedger([
      capture(a, null, "2026-11-22T00:00:00Z"),
      capture(b, a, "2026-11-22T00:00:01Z"),
      capture(c, b, "2026-11-22T00:00:02Z"),
      {
        type: "plan.item.closed",
        payload: {
          itemId: b,
          state: "done",
          reason: "Merged",
          evidence: [{ kind: "commit", ref: "abc", branch: "main" }],
          supersededBy: null,
          occurredAt: "2026-11-22T00:00:03Z",
        },
      },
    ]);
    const open = openPlanItems(ledger);
    expect(open.map((item) => item.itemId)).toEqual([a, c]);
    expect(open).toEqual([...ledger.items.values()].filter(planItemOpen));
    expect(open[0]).toBe(ledger.items.get(a));
    expect(Object.isFrozen(ledger.items.get(b)!.closed!.evidence[0])).toBe(true);
  });

  it("leaves a ledger already read unchanged when later events fold onto a copy", () => {
    // A kept fold shares its items with every ledger read from its rows, so no change is in place.
    const first = LayeredMap.empty(PLAN_ITEM_SHAPE);
    foldPlanItem(first, capture(a, null, "2026-11-22T00:00:00Z"));
    const read = planLedgerOf(first);
    const later = first.derive();
    foldPlanItem(later, {
      type: "plan.item.updated",
      payload: { itemId: a, parentId: null, title: "Moved", state: "in_progress", occurredAt: "x" },
    });
    foldPlanItem(later, {
      type: "plan.item.closed",
      payload: {
        itemId: a,
        state: "done",
        reason: "Merged",
        evidence: [],
        supersededBy: null,
        occurredAt: "y",
      },
    });
    expect(first.get(a)).toMatchObject({ title: a, state: "open", closed: null });
    expect(read.items.get(a)).toMatchObject({ title: a, state: "open", closed: null });
    expect(planLedgerOf(later).items.get(a)).toMatchObject({ title: "Moved", state: "done" });
    expect(openPlanItems(planLedgerOf(later))).toEqual([]);
  });
});
