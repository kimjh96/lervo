import { describe, expect, it } from "vitest";

import {
  ownerRuleJudgmentError,
  ownerRuleJudgmentErrorSummary,
  ownerRuleJudgmentErrorText,
  TURN_PROMISE_REQUIREMENT_ID,
} from "../src/index.js";

describe("how often a confirmed violation is wrong (ADR-0922)", () => {
  it("states what the reading found, with its sample, for an owner rule", () => {
    const { reread, wrong, undecided } = ownerRuleJudgmentError("rule_any")!;
    expect(wrong + undecided).toBeLessThanOrEqual(reread);
    expect(ownerRuleJudgmentErrorText("rule_any")).toBe(
      `A confirmation can be wrong: of ${reread} read again, ${wrong} broke no rule and ${undecided} could not be told.`,
    );
    expect(ownerRuleJudgmentErrorSummary("rule_any")).toBe(
      `${wrong} of ${reread} confirmations read again were wrong`,
    );
  });

  it("says unknown for the promise requirement, which the sample did not hold", () => {
    expect(ownerRuleJudgmentError(TURN_PROMISE_REQUIREMENT_ID)).toBeNull();
    for (const text of [
      ownerRuleJudgmentErrorText(TURN_PROMISE_REQUIREMENT_ID),
      ownerRuleJudgmentErrorSummary(TURN_PROMISE_REQUIREMENT_ID),
    ]) {
      expect(text).toContain("unknown");
      expect(text).not.toMatch(/\d/u);
    }
  });
});
