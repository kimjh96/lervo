// ADR-0853: how a rule had reached a session before an act: read since the context was last emptied,
// a launch kept across that, and anything the records do not prove unknown, never full.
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
  droppedRuleIds: [],
  ruleForms: [],
  callKinds: null,
  context: "session",
  contextStartedAt: trigger === "session_start" ? at : null,
  ...fields,
});
const carrying = (form: "full" | "title" | "id" | "counted") => ({ ruleForms: [{ ruleId, form }] });
const reach = (deliveries: RuleDelivery[], before = 100) =>
  ruleReachBefore({ deliveries, ruleId, before });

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

  it("counts a prompt as a new context only when its record says so", () => {
    const start = delivery(10, "session_start", carrying("full"));
    const prompt = (contextStartedAt: number) =>
      delivery(50, "prompt", { contextStartedAt, ...carrying("title") });
    expect(reach([start, prompt(10)]).heldInFull).toBe(true);
    expect(reach([start, prompt(50)])).toEqual({ lastForm: "title", heldInFull: false });
  });

  it("learns of an emptied context whose own record was lost from the next delivery", () => {
    expect(
      reach([
        delivery(10, "session_start"),
        delivery(20, "tool_call", { contextStartedAt: 10, ...carrying("full") }),
        delivery(60, "tool_call", { contextStartedAt: 50 }),
      ]),
    ).toEqual({ lastForm: "not_received", heldInFull: false });
  });

  it("forgets a path rule when the launch's rules are recorded again after a compaction", () => {
    const launched = { ruleForms: [{ ruleId: "rule_b", form: "full" as const }] };
    expect(
      reach([
        delivery(10, "launch", { contextStartedAt: 10, ...launched }),
        delivery(20, "tool_call", { contextStartedAt: 10, ...carrying("full") }),
        delivery(50, "launch", { contextStartedAt: 50, ...launched }),
      ]),
    ).toEqual({ lastForm: "not_received", heldInFull: false });
  });

  it("holds a launch's rule no longer once a later launch of the context dropped it", () => {
    const start = delivery(5, "session_start");
    const first = delivery(10, "launch", { contextStartedAt: 5, ...carrying("full") });
    const second = delivery(40, "launch", { contextStartedAt: 5, droppedRuleIds: [ruleId] });
    expect(reach([start, first, second], 30).heldInFull).toBe(true);
    expect(reach([start, first, second]).heldInFull).toBe(false);
    const third = delivery(60, "launch", { contextStartedAt: 5, ...carrying("full") });
    expect(reach([start, first, second, third])).toEqual({ lastForm: "full", heldInFull: true });
    // What a hook gave in the same context is in the conversation, not in the replaced prompt.
    const given = delivery(20, "tool_call", { contextStartedAt: 5, ...carrying("full") });
    expect(reach([start, first, given, second]).heldInFull).toBe(true);
  });

  it("counts nothing a subagent received, not even its later start", () => {
    const start = delivery(10, "session_start", carrying("title"));
    const subagent = (at: number, fields: Partial<RuleDelivery> = {}) =>
      delivery(at, "tool_call", { context: "subagent", contextStartedAt: 30, ...fields });
    expect(reach([start, subagent(31, carrying("full")), subagent(32)])).toEqual({
      lastForm: "title",
      heldInFull: false,
    });
    // Its forms being unknown says nothing of the session either.
    expect(reach([start, subagent(31, { ruleForms: null })]).heldInFull).toBe(false);
    // Nor does it empty what the session holds.
    const held = delivery(10, "session_start", carrying("full"));
    expect(reach([held, subagent(31)])).toEqual({ lastForm: "full", heldInFull: true });
  });

  it("is unknown where a record that does not say its context could change the answer", () => {
    const start = delivery(10, "session_start", carrying("title"));
    const unplaced = (at: number, fields: Partial<RuleDelivery> = {}) =>
      delivery(at, "tool_call", { context: "unknown", ...fields });
    const unknown = { lastForm: "unknown", heldInFull: null };
    expect(reach([start, unplaced(20, carrying("full"))])).toEqual(unknown);
    expect(reach([start, unplaced(20, { ruleForms: null })])).toEqual(unknown);
    expect(reach([start, unplaced(20, { contextStartedAt: 15 })])).toEqual(unknown);
    expect(reach([unplaced(20)])).toEqual(unknown);
    // Before the session's start, or carrying neither the rule nor a later start, it changes none.
    const known = { lastForm: "title", heldInFull: false };
    expect(reach([unplaced(5, carrying("full")), start])).toEqual(known);
    expect(reach([start, unplaced(20, { contextStartedAt: 10 })])).toEqual(known);
    expect(reach([start, unplaced(200, carrying("full"))])).toEqual(known);
  });

  it("keeps the running launch's rule beside a record that does not say its context", () => {
    const start = delivery(5, "session_start");
    const launch = delivery(10, "launch", { contextStartedAt: 5, ...carrying("full") });
    const unplaced = delivery(20, "tool_call", { context: "unknown", ruleForms: null });
    expect(reach([start, launch, unplaced])).toEqual({ lastForm: "unknown", heldInFull: true });
    // A launch that a later context's launch replaced does not come back through a later start.
    const replaced = delivery(50, "launch", { contextStartedAt: 50 });
    const later = delivery(70, "tool_call", { context: "unknown", contextStartedAt: 60 });
    expect(reach([start, launch, replaced, later])).toEqual({
      lastForm: "unknown",
      heldInFull: null,
    });
  });

  it("does not take a subagent's later start for the session's beside such a record", () => {
    const start = delivery(5, "session_start");
    const first = delivery(10, "launch", { contextStartedAt: 5, ...carrying("full") });
    const second = delivery(30, "launch", { contextStartedAt: 5 });
    const subagent = delivery(25, "tool_call", { context: "subagent", contextStartedAt: 20 });
    const unplaced = delivery(40, "tool_call", { context: "unknown", ruleForms: null });
    expect(reach([start, first, subagent, second, unplaced])).toEqual({
      lastForm: "unknown",
      heldInFull: true,
    });
  });

  it("leaves the last form unknown beside such a record when no start is known", () => {
    const launch = delivery(10, "launch", carrying("full"));
    const unplaced = delivery(20, "tool_call", { context: "unknown" });
    expect(reach([launch, unplaced])).toEqual({ lastForm: "unknown", heldInFull: true });
  });

  it("leaves out a recall, which carries memory and no rule", () => {
    const start = delivery(10, "session_start", carrying("full"));
    const recall = delivery(20, "recall", { context: "unknown", ruleForms: null });
    expect(reach([start, recall])).toEqual({ lastForm: "full", heldInFull: true });
  });

  it("ignores what arrived after the act", () => {
    expect(
      reach([delivery(10, "session_start"), delivery(200, "tool_call", carrying("full"))]),
    ).toEqual({ lastForm: "not_received", heldInFull: false });
  });

  it("is unknown for a session with no record, and when no record names the context's start", () => {
    const unknown = { lastForm: "unknown", heldInFull: null };
    expect(reach([])).toEqual(unknown);
    // The whole text came once, but nothing says the context was not emptied after it.
    expect(reach([delivery(20, "tool_call", carrying("full"))])).toEqual(unknown);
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

  it("proves only the launch's rules from records older than the context's start", () => {
    const old = { ruleForms: null, contextStartedAt: null, loadedRuleIds: [ruleId] };
    expect(reach([delivery(10, "session_start", old)])).toEqual({
      lastForm: "unknown",
      heldInFull: null,
    });
    expect(reach([delivery(10, "launch", old)])).toEqual({ lastForm: "full", heldInFull: true });
  });
});
