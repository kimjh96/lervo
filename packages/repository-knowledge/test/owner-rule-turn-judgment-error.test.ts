import { describe, expect, it } from "vitest";

import {
  OWNER_RULE_JUDGMENT_ERROR_SAMPLE,
  OWNER_RULE_JUDGMENT_ERROR_SUMMARY,
  OWNER_RULE_JUDGMENT_ERROR_TEXT,
} from "../src/index.js";

describe("how often a confirmed violation is wrong (ADR-0924)", () => {
  it("holds a sample whose outcomes fit in what was read again", () => {
    const { reread, wrong, undecided } = OWNER_RULE_JUDGMENT_ERROR_SAMPLE;
    expect(wrong + undecided).toBeLessThanOrEqual(reread);
  });

  it("says the rule at hand is unmeasured and names the sample with every outcome", () => {
    expect(OWNER_RULE_JUDGMENT_ERROR_TEXT).toBe(
      "A confirmation can be wrong; how often for this rule is unknown. In a sample of 16 owner rules from 2 projects, checked over whole turns, 35 of 78 confirmations read again did not break the rule and 1 could not be told.",
    );
    expect(OWNER_RULE_JUDGMENT_ERROR_SUMMARY).toBe(
      "how often wrong for this rule unknown; in a sample of 16 rules, 35 of 78 wrong, 1 undecided",
    );
  });
});
