// ADR-0853: how a rule had reached a session before an act: read since the last context reset, a
// launch kept across resets, and anything the records do not prove unknown, never full.
import { describe, expect, it } from "vitest";

import { ruleReachBefore } from "../src/rule-delivery-reach.js";
import type { RuleDelivery } from "../src/rule-delivery-reads.js";

const ruleId = "rule_a";
const delivery = (
  at: number,
  trigger: string,
  fields: Partial<RuleDelivery> = {},
): RuleDelivery => ({
  at,
  sessionDigest: "sha256:session",
  agentId: "agt_juno",
  turnDigest: `sha256:${trigger}-${at}`,
  trigger,
  decision: "context",
  selectedRules: 0,
  loadedRuleIds: [],
  ruleForms: [],
  callKinds: null,
  ...fields,
});
const carrying = (form: "full" | "title" | "id" | "counted") => ({ ruleForms: [{ ruleId, form }] });
const reach = (deliveries: RuleDelivery[], before = 100, resetsAtPrompt = false) =>
  ruleReachBefore({ deliveries, ruleId, before, resetsAtPrompt });

describe("a rule's reach before an act", () => {
  it("names the last form, and whether the whole text came since the reset", () => {
    const start = delivery(10, "session_start", carrying("full"));
    expect(reach([delivery(20, "tool_call", carrying("title")), start])).toEqual({
      lastForm: "title",
      heldInFull: true,
    });
    expect(
      reach([delivery(10, "session_start"), delivery(20, "tool_call", carrying("id"))]),
    ).toEqual({ lastForm: "id", heldInFull: false });
  });

  it("takes the fullest form of one answer that carried the rule twice", () => {
    const turnDigest = "sha256:one-answer";
    expect(
      reach([
        delivery(10, "session_start"),
        delivery(20, "tool_call", { turnDigest, ...carrying("full") }),
        delivery(21, "tool_call", { turnDigest, ...carrying("title") }),
      ]).lastForm,
    ).toBe("full");
  });

  it("forgets what came before a reset, but not what the launch put in the system prompt", () => {
    const reset = delivery(50, "session_start");
    expect(reach([delivery(20, "tool_call", carrying("full")), reset])).toEqual({
      lastForm: "not_received",
      heldInFull: false,
    });
    expect(reach([delivery(5, "launch", carrying("full")), reset])).toEqual({
      lastForm: "full",
      heldInFull: true,
    });
  });

  it("counts a prompt as a reset only where the provider signals none", () => {
    const records = [
      delivery(10, "session_start", carrying("full")),
      delivery(50, "prompt", carrying("title")),
    ];
    expect(reach(records).heldInFull).toBe(true);
    expect(reach(records, 100, true)).toEqual({ lastForm: "title", heldInFull: false });
  });

  it("ignores what arrived after the act", () => {
    expect(
      reach([delivery(10, "session_start"), delivery(200, "tool_call", carrying("full"))]),
    ).toEqual({ lastForm: "not_received", heldInFull: false });
  });

  it("is unknown for a session with no record, and with no reset among its records", () => {
    const unknown = { lastForm: "unknown", heldInFull: null };
    expect(reach([])).toEqual(unknown);
    expect(reach([delivery(20, "tool_call")])).toEqual(unknown);
  });

  it("proves only a whole rule from a record that does not say its forms", () => {
    const old = { ruleForms: null };
    const start = delivery(10, "session_start", { ...old, loadedRuleIds: [ruleId] });
    expect(reach([start])).toEqual({ lastForm: "full", heldInFull: true });
    // The later answer may have carried it by title, so the last form is not known.
    expect(reach([start, delivery(20, "tool_call", old)])).toEqual({
      lastForm: "unknown",
      heldInFull: true,
    });
    expect(reach([delivery(10, "session_start", old)])).toEqual({
      lastForm: "unknown",
      heldInFull: null,
    });
  });
});
