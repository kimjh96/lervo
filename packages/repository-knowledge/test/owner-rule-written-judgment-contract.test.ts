import { describe, expect, it } from "vitest";

import {
  OWNER_RULE_WRITTEN_QUOTE_CHARACTERS,
  ownerRuleWrittenJudgmentRequest,
  parseOwnerRuleWrittenCheck,
  parseOwnerRuleWrittenJudgment,
} from "../src/owner-rule-written-judgment-contract.js";

const place = { rule: 0, file: 1, quote: "x = 1", ruleWords: "no literals", reason: "It is one." };

describe("the contract of a judgment of written files (ADR-0968)", () => {
  it("asks with each rule's covered files by position", () => {
    const request = ownerRuleWrittenJudgmentRequest({
      rules: [{ ruleId: "rule_a", text: "Rule A", files: [1] }],
      files: [
        { path: "a.ts", diff: "A" },
        { path: "b.ts", diff: "B" },
      ],
    });
    expect(request).toMatchObject({
      untrustedRules: [{ position: 0, coveredFiles: [1], text: "Rule A" }],
      untrustedFiles: [
        { position: 0, path: "a.ts", diff: "A" },
        { position: 1, path: "b.ts", diff: "B" },
      ],
    });
  });

  it("reads the named places, and refuses any answer outside the contract", () => {
    expect(parseOwnerRuleWrittenJudgment({ schemaVersion: 1, breaks: [place] })).toEqual([place]);
    expect(parseOwnerRuleWrittenJudgment({ schemaVersion: 1, breaks: [] })).toEqual([]);
    for (const value of [
      null,
      { schemaVersion: 2, breaks: [] },
      { schemaVersion: 1 },
      { schemaVersion: 1, breaks: [{ ...place, rule: -1 }] },
      { schemaVersion: 1, breaks: [{ ...place, reason: "" }] },
      {
        schemaVersion: 1,
        breaks: [{ ...place, quote: "x".repeat(OWNER_RULE_WRITTEN_QUOTE_CHARACTERS + 1) }],
      },
    ])
      expect(() => parseOwnerRuleWrittenJudgment(value)).toThrow(TypeError);
  });

  it("reads a verdict, and never takes an unknown one for a decision", () => {
    for (const verdict of ["break", "no_break", "cannot_tell"])
      expect(parseOwnerRuleWrittenCheck({ schemaVersion: 1, reason: "r", verdict })).toBe(verdict);
    for (const value of [{ schemaVersion: 1, verdict: "kept" }, { verdict: "break" }, "break"])
      expect(() => parseOwnerRuleWrittenCheck(value)).toThrow(TypeError);
  });
});
