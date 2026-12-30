import { describe, expect, it } from "vitest";

import {
  ownerRuleWrittenAnswerInstruction,
  ownerRuleWrittenAnswerRequest,
  parseOwnerRuleWrittenAnswer,
  type OwnerRuleWrittenAnswerSubject,
} from "../src/index.js";

const valid = { schemaVersion: 1, verdict: "no_break", reason: "Allowed.", words: "A test reads" };

describe("the contract of the review of an answered break (ADR-1020)", () => {
  it("carries the rule's documents, the other rules, the file, the answer, and what was not read, apart", () => {
    const subject: OwnerRuleWrittenAnswerSubject = {
      rule: "Keep the surface small.",
      documents: [{ path: "docs/e.md", text: "A test reads its module.", cut: true }],
      otherRules: [{ ruleId: "rule_b", text: "A failure opens to its code." }],
      place: { path: "a.ts", quote: "q", ruleWords: "small", reason: "Wide.", linesThen: ["q;"] },
      file: { path: "a.ts", text: "q;", cut: false },
      shown: [{ path: "b.ts", text: "b", cut: false }],
      notRead: ["docs/gone.md"],
      answer: { kind: "not_a_break", words: "It is a test." },
    };
    expect(ownerRuleWrittenAnswerRequest(subject)).toMatchObject({
      task: "owner_rule_written_answer",
      untrustedRule: subject.rule,
      untrustedDocuments: subject.documents,
      untrustedOtherRules: subject.otherRules,
      untrustedPlace: subject.place,
      untrustedFile: subject.file,
      untrustedShown: subject.shown,
      notRead: ["docs/gone.md"],
      untrustedAnswer: subject.answer,
    });
  });

  it("is told of the named commit only where the answer names one", () => {
    const answer = { kind: "corrected", words: "Named." } as const;
    const shared = ownerRuleWrittenAnswerInstruction({ answer });
    expect(shared).not.toContain("lineHistory");
    const named = ownerRuleWrittenAnswerInstruction({ answer: { ...answer, correctedIn: "c" } });
    expect(named.startsWith(shared)).toBe(true);
    expect(named).toContain("lineHistory");
  });

  it("takes a decision within its bounds and nothing else", () => {
    expect(parseOwnerRuleWrittenAnswer(valid)).toEqual({
      verdict: "no_break",
      reason: "Allowed.",
      words: "A test reads",
    });
    for (const wrong of [
      null,
      { ...valid, schemaVersion: 2 },
      { ...valid, verdict: "maybe" },
      { ...valid, reason: "" },
      { ...valid, reason: "x".repeat(401) },
      { ...valid, words: "x".repeat(301) },
      { ...valid, words: undefined },
    ])
      expect(() => parseOwnerRuleWrittenAnswer(wrong)).toThrow(TypeError);
  });
});
