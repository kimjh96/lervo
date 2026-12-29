import { describe, expect, it } from "vitest";

import { ruleSendBackLines } from "../src/knowledge-rule-send-back-lines.js";

const RULE = {
  ruleId: "rule_a",
  held: { sentBack: 1, putRight: 1, brokenAgain: 0, notKnown: 0, unnamed: 0 },
  nextCall: {
    sentBack: 9,
    putRight: 4,
    brokenAgain: 2,
    notKnown: 3,
    undelivered: 5,
    ruleEnded: 0,
    covered: 0,
    foundOnlyByLineCheck: 6,
  },
};
const read = { status: "read" as const, rules: [RULE], unreadable: 0, mayBeCut: false };

describe("the day report's send-back lines (ADR-0945)", () => {
  it("count each path apart, with what followed", () => {
    expect(ruleSendBackLines(read)).toEqual([
      "Breaks sent back (ADR-0945), by rule:",
      "  rule_a",
      "    at the turn's end: 1 turn · put right 1 · broken again 0 · not known 0",
      "    at the next tool call: 9 breaks · put right 4 · broken again 2 · not known 3 · not yet delivered 5 · 6 in no turn judgment",
    ]);
  });

  it("name the held turns whose rules were not recorded", () => {
    const older = { ...RULE, held: { ...RULE.held, unnamed: 2 } };
    expect(ruleSendBackLines({ ...read, rules: [older] })[2]).toBe(
      "    at the turn's end: 1 turn · put right 1 · broken again 0 · not known 0 · 2 more held, for which rule not recorded",
    );
  });

  it("name the breaks a rule's end kept from a tool call, and guess at none in an older report", () => {
    const ended = { ...RULE, nextCall: { ...RULE.nextCall, ruleEnded: 2 } };
    expect(ruleSendBackLines({ ...read, rules: [ended] })[3]).toContain(
      " · not yet delivered 5 · 2 not delivered, their rule ended · 6 in no turn judgment",
    );
    const { ruleEnded: _ruleEnded, ...older } = RULE.nextCall;
    const line = ruleSendBackLines({ ...read, rules: [{ ...RULE, nextCall: older as never }] })[3];
    expect(line).not.toContain("ended");
    expect(line).not.toContain("undefined");
  });

  it("say what is missing beside the counts, and beside an empty day", () => {
    const short = ruleSendBackLines({ ...read, unreadable: 1, mayBeCut: true }).join("\n");
    expect(short).toContain("1 session record could not be read");
    expect(short).toContain("older send-backs of the day may be missing");
    expect(ruleSendBackLines({ ...read, rules: [], unreadable: 2 })).toEqual([
      "Breaks sent back (ADR-0945): none found.",
      expect.stringContaining("2 session records could not be read"),
    ]);
  });

  it("tell an older report and an unread day from a day that sent nothing back", () => {
    expect(ruleSendBackLines(undefined).join()).toContain("not recorded when this report");
    expect(ruleSendBackLines({ status: "unreadable", reason: "EACCES" }).join()).toContain(
      "could not be read from the session records: EACCES",
    );
    expect(ruleSendBackLines({ ...read, rules: [] })).toEqual([
      "Breaks sent back (ADR-0945): none on the day.",
    ]);
  });
});
