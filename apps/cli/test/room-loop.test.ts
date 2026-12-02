import { describe, expect, it } from "vitest";

import { roomExchangeAttentionItems } from "../src/room-exchange-attention.js";
import type { HeldFor } from "../src/room-routing-state.js";
import { anchorsIn, asksResume, loopDeciders, loopSummaryMessage } from "../src/room-loop.js";
import { newestEntry, OWN_COMMIT } from "../src/room-progress-sources.js";
import { ExchangeBudget } from "../src/room-exchange-budget.js";
import { ExchangeLoops } from "../src/room-exchange-loops.js";
import { RoomLedger } from "../src/room-ledger.js";
import { readRoutingState } from "../src/room-routing-read.js";
import { RoomRoutingStore } from "../src/room-routing-store.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  ROUTING_KEPT_MS,
  type RoutingState,
} from "../src/room-routing-state.js";

const hold: HeldFor = {
  sessionId: "s-noel",
  workspaceId: "wsp_1",
  agentId: "agt_noel",
  holder: "1:a",
  reason: "loop",
  digest: "d".repeat(64),
  fromAgentId: "agt_orin",
  fromRole: "Adversarial Reviewer",
  kind: "mention",
};
const mention = {
  repositoryRoot: "/repo",
  provider: "claude",
  workspaceId: "wsp_1",
  fromAgentId: "agt_orin",
  toAgentId: "agt_noel",
  joins: false,
};

describe("a stopped loop", () => {
  it("takes the resume line only on a line of its own, outside code", () => {
    expect(asksResume("Noel owns it.\nlervo: resume exchange\n@Noel go")).toBe(true);
    expect(asksResume("  Lervo: Resume exchange.  ")).toBe(true);
    expect(asksResume("Do not write lervo: resume exchange yet")).toBe(false);
    expect(asksResume("```\nlervo: resume exchange\n```")).toBe(false);
  });

  it("names the pull requests, plan items, and files a message names", () => {
    expect(
      anchorsIn("Blocked on #912 and pli_0cb7a86f; see apps/cli/src/room-exchange.ts:150. `#1`"),
    ).toEqual(["#912", "pli_0cb7a86f", "apps/cli/src/room-exchange.ts:150"]);
    expect(anchorsIn("```\n#77\n```")).toEqual([]);
  });

  it("is resumed by the product owner alone when one is hired, else by the lead, from inside the loop too", () => {
    const team = [
      { agentId: "agt_yuna", displayName: "Yuna", roleName: "Product Owner" },
      { agentId: "agt_juno", displayName: "Juno", roleName: "Core Engineer" },
    ];
    // The product owner decides even from inside the loop; the lead hears of it.
    expect(loopDeciders(team, "agt_juno")).toEqual({
      deciders: ["agt_yuna"],
      informed: ["agt_yuna", "agt_juno"],
      noProductOwner: false,
    });
    // Without a product owner, the lead decides, wherever it is: a loop guard never waits on the
    // owner. Its resume from inside the loop is Lervo debt (room-exchange-budget.test.ts).
    expect(loopDeciders(team.slice(1), "agt_juno")).toEqual({
      deciders: ["agt_juno"],
      informed: ["agt_juno"],
      noProductOwner: true,
    });
    // Only with neither a product owner nor a lead does the owner's turn alone resume it.
    expect(loopDeciders(team.slice(1), undefined).deciders).toEqual([]);
  });

  it("summarizes the loop for one turn, and says what it could not check", () => {
    const text = loopSummaryMessage({
      reason: "loop",
      agents: ["Yuna", "Noel", "Orin"],
      turns: 6,
      limit: 6,
      looked: false,
      sinceMs: Date.parse("2026-12-02T01:00:00Z"),
      anchors: ["#912"],
      recent: [{ speaker: "Orin", text: "Acknowledged. ".repeat(40) }],
      waiting: 2,
      unread: ["the forge observations"],
      noProductOwner: true,
    });
    expect(text).toContain("Yuna, Noel, Orin wrote back and forth in 6 turns since 01:00:00Z");
    expect(text).toContain("Lervo could not read the forge observations");
    expect(text).toContain("They are stuck on: #912.");
    expect(text).toContain("2 messages between them are held, not dropped.");
    expect(text).toMatch(/- Orin: "Acknowledged\. .{150,}…"/u);
    expect(text).toContain("No product owner is hired");
  });
});

describe("commit evidence from a worktree's HEAD reflog", () => {
  it("counts the worktree's own commits, never a merge or pull from main", () => {
    const reflog = [
      "HEAD@{1700000300}\tmerge origin/main: Merge made by the 'ort' strategy.",
      "HEAD@{1700000200}\tpull --ff-only: Fast-forward",
      "HEAD@{1700000100}\tcommit (merge): Merge branch 'main'",
      "HEAD@{1700000050}\tcommit: fix(cli): hold instead of drop",
      "HEAD@{1600000000}\tcommit: an older one",
    ].join("\n");
    const own = (subject: string) => OWN_COMMIT.test(subject);
    expect(newestEntry(reflog, 1_700_000_000_000, own)).toBe(1_700_000_050_000);
    expect(newestEntry(reflog, 1_700_000_060_000, own)).toBeNull();
    expect(OWN_COMMIT.test("commit (amend): reword")).toBe(true);
  });
});

describe("the exchange's routing state", () => {
  it("keeps what the exchange holds through the file, whatever its age, and counts at the bound", () => {
    const now = 10 * ROUTING_KEPT_MS;
    let state: RoutingState = EMPTY_ROUTING_STATE;
    state = applyRoutingChange(state, {
      kind: "made",
      delivery: { deliveryId: "old", depth: 3, from: "Orin", mention, heldFor: hold, atMs: 1 },
    });
    state = applyRoutingChange(state, {
      kind: "made",
      delivery: { deliveryId: "stale", depth: 1, from: "Orin", atMs: 1 },
    });
    state = applyRoutingChange(state, {
      kind: "held_counted",
      deliveryIds: [],
      counted: {
        workspaceId: "wsp_1",
        agentId: "agt_noel",
        count: 4,
        senders: ["Orin"],
        oldestAtMs: 1,
        repositoryRoot: "/repo",
      },
    });
    state = applyRoutingChange(state, {
      kind: "exchange_stopped",
      stop: {
        loopId: "loop_1",
        workspaceId: "wsp_1",
        reason: "loop",
        atMs: 2,
        agents: ["agt_orin", "agt_noel"],
        deciders: ["agt_juno"],
        noProductOwner: true,
      },
    });
    const read = readRoutingState(JSON.parse(JSON.stringify(state)), now);
    expect(read.deliveries.map((item) => item.deliveryId)).toEqual(["old"]);
    expect(read.counted).toEqual(state.counted);
    expect(read.stopped).toEqual(state.stopped);

    const [item] = roomExchangeAttentionItems(read, "/repo");
    expect(item).toMatchObject({
      kind: "room_exchange_held",
      state: "lervo_debt",
      workspaceId: "wsp_1",
      waiting: 5,
      stopped: "loop",
      deciders: ["agt_juno"],
      noProductOwner: true,
      requiresUserAction: false,
    });
    expect(roomExchangeAttentionItems(read, "/elsewhere")).toEqual([]);

    // A batch takes held deliveries out of the exchange's hands; a resume clears the stop.
    const batched = applyRoutingChange(read, { kind: "held_batched", deliveryIds: ["old"] });
    expect(batched.deliveries[0]?.heldFor).toBeUndefined();
    expect(
      applyRoutingChange(read, { kind: "exchange_resumed", workspaceId: "wsp_1" }).stopped,
    ).toEqual([]);
  });
});

describe("who resumes a stopped loop", () => {
  const without = [
    { agentId: "agt_noel", displayName: "Noel", roleName: "Core Engineer" },
    { agentId: "agt_haru", displayName: "Haru", roleName: "Core Engineer" },
  ];
  const withOwner = [
    ...without,
    { agentId: "agt_yuna", displayName: "Yuna", roleName: "Product Owner" },
  ];
  function stopped(team: typeof without) {
    const routing = new RoomRoutingStore(() => 1_000);
    const ledger = new RoomLedger(
      () => 1_000,
      () => undefined,
      () => undefined,
    );
    const notice = (code: string, parameters: Record<string, string | number>) =>
      ({
        kind: "item",
        content: { kind: "lervo_notice", code, parameters },
        createdAtMs: 1,
      }) as const;
    const context = {
      workspaceId: "wsp_1",
      projectId: "prj_1",
      repositoryRoot: "/repo",
      agentId: "agt_noel",
      leadAgentId: "agt_noel",
      team,
      sessions: new Map([
        ["agt_noel", "s-noel"],
        ["agt_haru", "s-haru"],
      ]),
    };
    let next = 0;
    const loops = new ExchangeLoops(
      () => 1_000,
      () => `loop_${++next}`,
      ledger,
      routing,
      notice,
      () => [],
      (_context, agentId) => `s-${agentId.slice(4)}`,
      new ExchangeBudget(() => 1_000),
    );
    const streak = [0, 1, 2, 3, 4, 5].map((index) => ({
      turn: index,
      from: index % 2 === 0 ? "agt_noel" : "agt_haru",
      to: [index % 2 === 0 ? "agt_haru" : "agt_noel"],
      beganMs: index,
      atMs: index,
      anchors: [],
      idle: true,
    }));
    loops.stop(context, "loop", streak, "ack", []);
    return { loops, routing, context };
  }

  it("lets the lead resume a loop it is in when no product owner is hired, and records Lervo debt", () => {
    const { loops, routing, context } = stopped(without);
    expect(routing.stopOf("wsp_1")?.deciders).toEqual(["agt_noel"]);
    const lead = without[0]!;
    expect(loops.resumedBy(context, lead, "lervo: resume exchange\n@Haru go on.", () => 2)).toEqual(
      [
        expect.objectContaining({
          content: expect.objectContaining({ code: "room_exchange_resumed" }),
        }),
      ],
    );
    expect(routing.stopOf("wsp_1")).toBeUndefined();
    // The resume is kept as Lervo debt, which attention names.
    expect(routing.debtsOf("wsp_1")).toMatchObject([{ loopId: "loop_1", agentId: "agt_noel" }]);
    const [item] = roomExchangeAttentionItems(
      { ...EMPTY_ROUTING_STATE, debts: routing.debtsOf("wsp_1") },
      "/repo",
    );
    expect(item).toMatchObject({ state: "lervo_debt", resumedFromInside: ["agt_noel"] });
  });

  it("hears only the product owner when one is hired, never the lead inside the loop", () => {
    const { loops, routing, context } = stopped(withOwner);
    expect(routing.stopOf("wsp_1")?.deciders).toEqual(["agt_yuna"]);
    expect(loops.resumedBy(context, withOwner[0]!, "lervo: resume exchange", () => 2)).toBeNull();
    expect(routing.stopOf("wsp_1")).toBeDefined();
    expect(
      loops.resumedBy(context, withOwner[2]!, "lervo: resume exchange", () => 2),
    ).not.toBeNull();
    expect(routing.stopOf("wsp_1")).toBeUndefined();
  });
});
