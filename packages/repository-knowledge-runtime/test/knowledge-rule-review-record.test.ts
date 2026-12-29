// What a survey adds to the rule review's record, and which quotes nothing of holds any more.
import type { KnowledgeRuleEndingCandidate } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { quoteIsOver } from "../src/knowledge-rule-holds-now.js";
import {
  withKnowledgeRuleSurvey,
  type KnowledgeRuleReviewState,
} from "../src/knowledge-rule-review-record.js";
import { ruleId } from "./knowledge-rule-review-fixture.js";

const [A, B] = [ruleId("a"), ruleId("b")];
const contentHashes = new Map([
  [A, `sha256:${"1".repeat(64)}`],
  [B, `sha256:${"2".repeat(64)}`],
]);
const ending = (rule: string, quote: string): KnowledgeRuleEndingCandidate => ({
  ruleId: rule,
  quote,
  endsWhen: "It is gone.",
  endsOn: null,
  probes: ["legacyMode"],
});
const checked = { at: "2026-06-01T00:00:00.000Z", outcome: "kept", failures: 0 };

describe("a survey that names what an earlier one did", () => {
  const first = withKnowledgeRuleSurvey(
    { survey: null, overlaps: [], endings: [] },
    { overlaps: [[A, B]], endings: [ending(A, "Remove the switch today.")], unfounded: 0 },
    contentHashes,
  );
  const answered: KnowledgeRuleReviewState = {
    ...first,
    overlaps: first.overlaps.map((entry) => ({ ...entry, checked })),
    endings: first.endings.map((entry) => ({ ...entry, checked })),
  };
  const again = (candidate: KnowledgeRuleEndingCandidate) =>
    withKnowledgeRuleSurvey(
      answered,
      { overlaps: [[A, B]], endings: [candidate], unfounded: 0 },
      contentHashes,
    );

  it.each([
    ["less of the sentence", "Remove the switch"],
    ["more than the sentence", "Remove the switch today. Then tell the owner."],
  ])("keeps the answers when it quotes %s", (_name, quote) => {
    expect(again(ending(A, quote))).toEqual(answered);
  });

  it("adds the same words of another rule", () => {
    const { endings } = again(ending(B, "Remove the switch today."));
    expect(endings).toMatchObject([
      { candidate: { ruleId: A }, checked },
      { candidate: { ruleId: B }, contentHash: contentHashes.get(B), checked: null },
    ]);
  });
});

describe("a quote of a sentence that is over", () => {
  const over = new Set(["Remove the switch today."]);

  it("is over when the sentence holds all of it, and not when it says more", () => {
    expect(quoteIsOver("the switch", over)).toBe(true);
    expect(quoteIsOver("Remove the switch today. Then tell the owner.", over)).toBe(false);
  });

  it("is over when sentences that are over fill it, and not while one of them holds", () => {
    const quote = "Remove the switch today. Then tell the owner.";
    expect(quoteIsOver(quote, new Set([...over, "Then tell the owner."]))).toBe(true);
    expect(quoteIsOver(quote, new Set([...over, "Then tell"]))).toBe(false);
  });
});
