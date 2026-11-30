import { describe, expect, it } from "vitest";

import {
  applyRoutingChange,
  type DeliveredTurn,
  EMPTY_ROUTING_STATE,
  ROUTING_ANSWERED_LIMIT,
  ROUTING_KEPT_MS,
  type RoutingChange,
  type RoutingState,
} from "../src/room-routing-state.js";
import { readRoutingState } from "../src/room-routing-read.js";

const mention = {
  repositoryRoot: "/repo",
  provider: "claude",
  workspaceId: "wsp_1",
  fromAgentId: "agt_elio",
  toAgentId: "agt_ciel",
  joins: false,
};

function turn(mentionId: string, deliveredAtMs = 10): DeliveredTurn {
  return { mentionId, sessionId: "s-ciel", depth: 1, eventId: "evt_1", mention, deliveredAtMs };
}

const apply = (changes: readonly RoutingChange[], from: RoutingState = EMPTY_ROUTING_STATE) =>
  changes.reduce(applyRoutingChange, from);

describe("a room's routing state", () => {
  it("keeps who owes whom until the answer settles it, each pair once", () => {
    const owed = { workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_elio", atMs: 1 };
    const asked = apply([
      { kind: "owe", owed },
      { kind: "owe", owed: { ...owed, atMs: 2 } },
      { kind: "owe", owed: { ...owed, waiting: "agt_arin", atMs: 3 } },
    ]);
    expect(asked.owed.map((item) => [item.waiting, item.atMs])).toEqual([
      ["agt_elio", 2],
      ["agt_arin", 3],
    ]);
    const settled = apply(
      [{ kind: "settle", workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_elio" }],
      asked,
    );
    expect(settled.owed.map((item) => item.waiting)).toEqual(["agt_arin"]);
  });

  it("remembers that a waiting agent was told, until it asks again", () => {
    const owed = { workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_elio", atMs: 1 };
    const pair = { workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_elio" };
    const told = apply([
      { kind: "owe", owed },
      { kind: "told", ...pair },
    ]);
    expect(told.owed).toEqual([{ ...owed, told: true }]);
    expect(readRoutingState(told, 2).owed).toEqual([{ ...owed, told: true }]);
    // A new question from the same agent starts over.
    expect(apply([{ kind: "owe", owed: { ...owed, atMs: 3 } }], told).owed).toEqual([
      { ...owed, atMs: 3 },
    ]);
    // Telling an agent that no longer waits changes nothing.
    expect(apply([{ kind: "told", ...pair }])).toEqual(EMPTY_ROUTING_STATE);
  });

  it("keeps a delivery until the session host sends it", () => {
    const delivery = { deliveryId: "dlv_1", depth: 2, from: "Elio", mention, atMs: 1 };
    const made = apply([{ kind: "made", delivery }]);
    expect(made.deliveries).toEqual([delivery]);
    expect(apply([{ kind: "taken", deliveryId: "dlv_1" }], made).deliveries).toEqual([]);
  });

  it("closes a delivered turn once, and never opens an answered mention again", () => {
    const open = apply([{ kind: "delivered", turn: turn("mnt_1") }]);
    expect(open.receipts.map((item) => item.mentionId)).toEqual(["mnt_1"]);
    const answered = apply([{ kind: "answered", mentionId: "mnt_1", atMs: 20 }], open);
    expect(answered.receipts).toEqual([]);
    expect(answered.answered).toEqual([{ mentionId: "mnt_1", atMs: 20 }]);
    // Another process that saw the same turn start changes nothing.
    expect(apply([{ kind: "delivered", turn: turn("mnt_1") }], answered)).toEqual(answered);
  });

  it("keeps a claimed turn open until its claim closes it, and lets the standing claim stand", () => {
    const claim = (by: string, over?: string) =>
      ({
        kind: "claim",
        mentionId: "mnt_1",
        atMs: 20,
        by,
        holder: by.split(":")[0] ?? by,
        ...(over === undefined ? {} : { over }),
      }) as const;
    const open = apply([{ kind: "delivered", turn: turn("mnt_1") }]);
    const first = apply([claim("old:1")], open);
    // The turn stays open: its routing is not done until the claim closes it.
    expect(first.receipts).toEqual([
      { ...turn("mnt_1"), claim: { by: "old:1", holder: "old", atMs: 20 } },
    ]);
    expect(first.answered).toEqual([]);
    expect(readRoutingState(first, 30)).toEqual(first);
    // Another claim, and a close that is not the claim's own, change nothing.
    expect(
      apply([claim("new:1"), { kind: "answered", mentionId: "mnt_1", atMs: 22 }], first),
    ).toEqual(first);
    // A claim that names the standing one as over, because its process ended, takes it.
    const taken = apply([claim("new:1", "old:1")], first);
    expect(taken.receipts[0]?.claim).toEqual({ by: "new:1", holder: "new", atMs: 20 });
    // The claim's own close ends it, once.
    const closed = apply([{ kind: "answered", mentionId: "mnt_1", atMs: 25, by: "new:1" }], taken);
    expect(closed.receipts).toEqual([]);
    expect(closed.answered).toEqual([{ mentionId: "mnt_1", atMs: 25, by: "new:1" }]);
    expect(apply([claim("old:2"), claim("new:2", "new:1")], closed)).toEqual(closed);
  });

  it("closes at once a claimed mention whose turn the state no longer holds", () => {
    const claimed = apply([
      { kind: "claim", mentionId: "mnt_9", atMs: 20, by: "old:1", holder: "old" },
      { kind: "claim", mentionId: "mnt_9", atMs: 21, by: "new:1", holder: "new" },
    ]);
    expect(claimed.answered).toEqual([{ mentionId: "mnt_9", atMs: 20, by: "old:1" }]);
  });

  it("leaves the same state when a change is applied twice", () => {
    const changes: RoutingChange[] = [
      { kind: "delivered", turn: turn("mnt_1") },
      { kind: "answered", mentionId: "mnt_1", atMs: 20 },
      { kind: "taken", deliveryId: "dlv_missing" },
    ];
    expect(apply(changes, apply(changes))).toEqual(apply(changes));
  });

  it("bounds the answered mentions, dropping the oldest", () => {
    const changes = Array.from({ length: ROUTING_ANSWERED_LIMIT + 2 }, (_, index) => ({
      kind: "answered" as const,
      mentionId: `mnt_${index}`,
      atMs: index,
    }));
    const state = apply(changes);
    expect(state.answered).toHaveLength(ROUTING_ANSWERED_LIMIT);
    expect(state.answered[0]?.mentionId).toBe("mnt_2");
  });

  it("reads a file without what is malformed or older than a day", () => {
    const now = ROUTING_KEPT_MS + 1_000;
    const state = readRoutingState(
      {
        schemaVersion: 1,
        owed: [
          { workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_elio", atMs: 2_000 },
          { workspaceId: "wsp_1", agentId: "agt_ciel", waiting: "agt_old", atMs: 500 },
          { workspaceId: "wsp_1", agentId: 7, waiting: "agt_elio", atMs: 2_000 },
        ],
        deliveries: [
          { deliveryId: "dlv_1", depth: 1, from: "Elio", atMs: 2_000, text: "never kept" },
          { deliveryId: "dlv_2", depth: 1, from: "Elio", atMs: 2_000, origin: { code: "other" } },
        ],
        receipts: [turn("mnt_1", 2_000), turn("mnt_old", 500), { mentionId: "mnt_bad" }],
        answered: "not a list",
      },
      now,
    );
    expect(state.owed.map((item) => item.waiting)).toEqual(["agt_elio"]);
    expect(state.deliveries.map((item) => item.deliveryId)).toEqual(["dlv_1"]);
    expect(state.receipts.map((item) => item.mentionId)).toEqual(["mnt_1"]);
    expect(state.answered).toEqual([]);
    expect(readRoutingState("garbage", now)).toEqual(EMPTY_ROUTING_STATE);
  });
});
