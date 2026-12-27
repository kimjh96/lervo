// ADR-0853: the day report's reach per agent, where its scan starts, and a store that cannot be
// read reported with its code instead of as a day with no deliveries.
import { describe, expect, it, vi } from "vitest";

import { ruleDeliveryCounts } from "../src/rule-delivery-counts.js";
import type { RuleDelivery, RuleDeliveryScan, TurnRulesCheck } from "../src/rule-delivery-reads.js";
import { ruleDeliverySection } from "../src/rule-delivery-section.js";

const day = "2026-12-21";
const delivery = (fields: Partial<RuleDelivery>): RuleDelivery => ({
  at: 1,
  sessionDigest: "sha256:session",
  agentId: "agt_juno",
  turnDigest: "sha256:turn",
  trigger: "tool_call",
  decision: "context",
  selectedRules: 0,
  loadedRuleIds: [],
  droppedRuleIds: [],
  ruleForms: [],
  callKinds: ["read"],
  context: "session",
  contextStartedAt: null,
  ...fields,
});
const turn = (fields: Partial<TurnRulesCheck>): TurnRulesCheck => ({
  at: 1,
  agentId: "agt_juno",
  writtenPaths: 1,
  uncheckedWrites: 0,
  missingRules: 0,
  uncountedRules: 0,
  ...fields,
});
const scanned = (fields: Partial<RuleDeliveryScan>) =>
  vi.fn(async (window: { afterSeq: number }): Promise<RuleDeliveryScan> => ({
    deliveries: [],
    turns: [],
    afterSeq: window.afterSeq,
    throughSeq: 9,
    ...fields,
  }));

describe("ruleDeliveryCounts", () => {
  it("counts each tool call delivery once, by the most its calls do", () => {
    const counts = ruleDeliveryCounts([
      delivery({
        callKinds: ["read", "commit"],
        decision: "deny",
        selectedRules: 2,
        loadedRuleIds: ["a", "b"],
      }),
      delivery({ callKinds: ["possible_write", "read"], selectedRules: 1, loadedRuleIds: ["a"] }),
      delivery({ callKinds: ["possible_write", "write"] }),
      delivery({ callKinds: null }),
      delivery({ callKinds: ["unknown"] }),
      delivery({ trigger: "session_start", callKinds: null }),
    ]);
    expect(counts).toEqual({
      action: { deliveries: 1, withRules: 1, denied: 1, wholeRules: 2 },
      write: { deliveries: 1, withRules: 0, denied: 0, wholeRules: 0 },
      possible_write: { deliveries: 1, withRules: 1, denied: 0, wholeRules: 1 },
      read: { deliveries: 0, withRules: 0, denied: 0, wholeRules: 0 },
      unknown: { deliveries: 2, withRules: 0, denied: 0, wholeRules: 0 },
    });
  });
});

describe("ruleDeliverySection", () => {
  it("splits an agent's writing turns into held, missing, and not proven", async () => {
    const section = await ruleDeliverySection({
      day,
      earlierReport: async () => null,
      scan: scanned({
        turns: [
          turn({}),
          turn({ missingRules: 1, uncheckedWrites: 1 }),
          turn({ writtenPaths: 0, uncheckedWrites: 1 }),
          turn({ uncountedRules: 3 }),
          turn({ writtenPaths: 0 }),
        ],
      }),
    });
    expect(section.status === "read" && section.agents).toEqual([
      expect.objectContaining({
        agentId: "agt_juno",
        writingTurns: 4,
        heldTurns: 1,
        missingTurns: 1,
        unprovenTurns: 2,
        writtenPaths: 3,
      }),
    ]);
  });

  it("starts after what an earlier report's action scan saw, before reports had this section", async () => {
    const scan = scanned({});
    await ruleDeliverySection({
      day,
      earlierReport: async (name) =>
        name === "2026-12-19"
          ? {
              readAt: "2026-12-20T00:30:00.000Z",
              actionChecks: { status: "read", afterSeq: 0, throughSeq: 40, agents: [] },
            }
          : null,
      scan,
    });
    expect(scan).toHaveBeenCalledWith({
      from: "2026-12-21T00:00:00.000Z",
      to: "2026-12-22T00:00:00.000Z",
      afterSeq: 40,
    });
  });

  it("reports a store it cannot read by its code", async () => {
    const section = await ruleDeliverySection({
      day,
      earlierReport: async () => null,
      scan: async () => {
        throw Object.assign(new Error("cannot open /Users/someone"), { code: "SQLITE_CANTOPEN" });
      },
    });
    expect(section).toEqual({ status: "unreadable", reason: "SQLITE_CANTOPEN" });
  });
});
