// When the rule review asks again: pure decisions over its record, without a store or a provider.
import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEndingDue,
  knowledgeRuleOverlapDue,
  knowledgeRuleSurveyDue,
} from "../src/knowledge-rule-review-due.js";
import { ruleId } from "./knowledge-rule-review-fixture.js";

const START = Date.UTC(2026, 5, 1);
const HOUR = 60 * 60 * 1000;
const at = new Date(START).toISOString();
const after = (hours: number) => new Date(START + hours * HOUR);
const answered = { at, outcome: "stands", failures: 0 };
const failed = (failures: number) => ({ at, outcome: "failed", failures });

const overlap = (checked: ReturnType<typeof failed> | null) => ({
  rules: [
    { ruleId: ruleId("a"), contentHash: "sha256:a" },
    { ruleId: ruleId("b"), contentHash: "sha256:b" },
  ] as Parameters<typeof knowledgeRuleOverlapDue>[0]["rules"],
  checked,
});
const ending = (checked: ReturnType<typeof failed> | null, lookedAt: string | null) =>
  ({ checked, lookedAt }) as Parameters<typeof knowledgeRuleEndingDue>[0];

describe("a question without an answer", () => {
  it("waits six hours, then twice as long each time, and a week at most", () => {
    const due = (failures: number, hours: number) =>
      knowledgeRuleOverlapDue(overlap(failed(failures)), after(hours));
    expect([due(1, 5), due(1, 6), due(2, 11), due(2, 12)]).toEqual([false, true, false, true]);
    expect([due(40, 7 * 24 - 1), due(40, 7 * 24)]).toEqual([false, true]);
  });

  it("waits as an ending the project was never looked at for, and as one it was", () => {
    for (const lookedAt of [null, new Date(START - 48 * HOUR).toISOString()]) {
      expect(knowledgeRuleEndingDue(ending(failed(1), lookedAt), after(5))).toBe(false);
      expect(knowledgeRuleEndingDue(ending(failed(1), lookedAt), after(6))).toBe(true);
    }
  });

  it("is a survey tried again on the same rules, though they did not change", () => {
    const survey = { ...failed(1), digest: "same" };
    expect(knowledgeRuleSurveyDue(survey, "same", after(5))).toBe(false);
    expect(knowledgeRuleSurveyDue(survey, "same", after(6))).toBe(true);
  });
});

describe("a question with an answer", () => {
  it("is asked once for an overlap, and looked at daily for an ending", () => {
    expect(knowledgeRuleOverlapDue(overlap(null), after(0))).toBe(true);
    expect(knowledgeRuleOverlapDue(overlap(answered), after(24 * 365))).toBe(false);
    expect(knowledgeRuleEndingDue(ending(null, null), after(0))).toBe(true);
    expect(knowledgeRuleEndingDue(ending(answered, at), after(23))).toBe(false);
    expect(knowledgeRuleEndingDue(ending(answered, at), after(24))).toBe(true);
  });

  it("is a survey asked again only for other rules, a day later at the earliest", () => {
    const survey = { ...answered, digest: "same" };
    expect(knowledgeRuleSurveyDue(null, "same", after(0))).toBe(true);
    expect(knowledgeRuleSurveyDue(survey, "same", after(24 * 365))).toBe(false);
    expect(knowledgeRuleSurveyDue(survey, "other", after(23))).toBe(false);
    expect(knowledgeRuleSurveyDue(survey, "other", after(24))).toBe(true);
  });
});
