// ADR-0728 and ADR-0729: the endings' size notice and the conversation language check.
import { describe, expect, it } from "vitest";

import {
  conversationLanguageMismatchItems,
  everyReplyRulesLargeItems,
} from "../src/every-reply-attention.js";

type Rule = {
  ruleId: string;
  contentHash: string;
  block: string;
  everyReply?: true;
  fixedLanguage?: string;
};
const rule = (id: string, extra: Partial<Rule> = {}, length = 100): Rule => ({
  ruleId: `rule_${id}`,
  contentHash: `sha256:${id}`,
  block: `Owner rule rule_${id}:\n${"x".repeat(length)}`,
  ...extra,
});
const placed = (id: string, language?: string, length = 100) =>
  rule(
    id,
    { everyReply: true, ...(language === undefined ? {} : { fixedLanguage: language }) },
    length,
  );

describe("conversation_language_mismatch (ADR-0729)", () => {
  const check = (rules: Rule[], policyLanguage: string | null) =>
    conversationLanguageMismatchItems({ set: { rules }, policyLanguage });

  it("clears when the placed rule and the policy agree", () => {
    expect(check([placed("ko", "ko"), rule("other")], "ko")).toEqual([]);
    // The policy may name a region; only its primary subtag is compared.
    expect(check([placed("ko", "ko")], "ko-KR")).toEqual([]);
    // Nothing fixes a language and the policy names none.
    expect(check([placed("tone")], null)).toEqual([]);
  });

  it("appears when a confirmed rule's language differs from the policy's", () => {
    expect(check([placed("ko", "ko")], "en")).toMatchObject([
      {
        kind: "conversation_language_mismatch",
        state: "observed",
        reason: "rule_differs",
        policyLanguage: "en",
        rules: [{ ruleId: "rule_ko", language: "ko" }],
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
      },
    ]);
  });

  it("appears when the policy names none while a rule fixes one", () => {
    expect(check([placed("ko", "ko")], null)).toMatchObject([
      { reason: "policy_unset", policyLanguage: null },
    ]);
  });

  it("appears when the policy names one and no placed rule fixes it", () => {
    // A language rule not placed yet rides in the block, not in the endings.
    expect(check([rule("ko"), placed("tone")], "ko")).toMatchObject([
      { reason: "no_rule", policyLanguage: "ko", rules: [] },
    ]);
  });

  it("names both rules when two fix different languages", () => {
    const [item] = check([placed("ko", "ko"), placed("en", "en")], "ko");
    expect(item).toMatchObject({
      reason: "rules_differ",
      rules: [
        { ruleId: "rule_en", language: "en" },
        { ruleId: "rule_ko", language: "ko" },
      ],
    });
    expect(item!.instruction).toContain("rule_en (en), rule_ko (ko)");
  });
});

describe("every_reply_rules_large (ADR-0728)", () => {
  it("appears above 1,000 characters and clears at or under them, cutting nothing", () => {
    expect(everyReplyRulesLargeItems({ rules: [placed("ko", "ko", 150)] })).toEqual([]);
    const [item] = everyReplyRulesLargeItems({
      rules: [placed("a", undefined, 700), placed("b", undefined, 400), rule("c")],
    });
    expect(item).toMatchObject({
      kind: "every_reply_rules_large",
      threshold: 1000,
      rules: 2,
      unplaced: 1,
      largest: [
        { ruleId: "rule_a", characters: 719 },
        { ruleId: "rule_b", characters: 419 },
      ],
      actionOwner: "agent",
      requiresUserAction: false,
    });
    expect(item!.characters).toBeGreaterThan(1000);
  });
});
