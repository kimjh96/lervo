import type { HeldCapture } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { heldLaterRuleLines } from "../src/held-capture-attention-text.js";
import { instructionCaptureAttentionItems } from "../src/instruction-capture-attention.js";

const held: HeldCapture = {
  captureId: "kcap_0123456789abcdef01234567",
  kind: "owner_words_unmatched",
  source: "terminal_prompt",
  title: "Review every change",
  statement: "Every change gets one review.",
  subjectKey: null,
  summaryHash: "sha256:0",
  capturedAt: "2026-12-09T00:00:00.000Z",
  reasonIds: ["cross_check_disagreed"],
};

const instruction = (entry: HeldCapture) =>
  instructionCaptureAttentionItems({
    candidates: [],
    held: [entry],
    applied: { rules: [], totalCount: 0 },
  })[0]!.instruction;

describe("a held restatement of a diverged owner rule (ADR-0809)", () => {
  it("says the rule it would replace stays in force, and how to restate or retire it", () => {
    const text = instruction({ ...held, restates: "rule_0123456789abcdef01234567" });
    expect(text).toContain("restated owner rule rule_0123456789abcdef01234567");
    expect(text).toContain("(cross_check_disagreed)");
    expect(text).toContain("The rule stays in force as it is.");
    expect(text).toContain("lervo knowledge rules show rule_0123456789abcdef01234567");
    expect(text).not.toContain("not in force");
  });

  // Later owner words kept, or a full held-rule folder: the restatement is still not stored.
  it.each([[["later_owner_words_kept"]], [["cross_check_disagreed", "held_rules_full"]]])(
    "says the restated rule stays in force when the restatement is held for %j",
    (reasonIds) => {
      const text = instruction({ ...held, reasonIds, restates: "rule_0123456789abcdef01234567" });
      expect(text).toContain(`(${reasonIds.join(", ")})`);
      expect(text).toContain("The rule stays in force as it is.");
      expect(text).not.toContain("not in force");
    },
  );

  it("keeps saying a submitted rule the owner's words did not confirm is not in force", () => {
    expect(instruction(held)).toContain("so it is not in force");
  });

  it("says a rule held for its length is too long, not that the owner's words did not confirm it", () => {
    const text = instruction({ ...held, reasonIds: ["rule_text_invalid"] });
    expect(text).toContain("too long for one rule (rule_text_invalid), so it is not in force");
    expect(text).not.toContain("did not confirm");
  });
});

describe("a rule held because the owner said something later (ADR-1084)", () => {
  const ruleId = "rule_89abcdef0123456789abcdef";
  const later: HeldCapture = {
    ...held,
    reasonIds: ["later_owner_words_kept"],
    laterRules: [
      {
        ruleId,
        saidAt: "2026-12-08T00:00:00.000Z",
        reason: "contradicts",
        laterText: "Every change gets two reviews.",
        ruleText: "Every change gets one review.",
      },
    ],
  };

  it("names the later rule, when the owner said it, and the text of both that conflicts", () => {
    expect(instruction(later)).toContain(`lervo knowledge rules show ${ruleId}`);
    expect(heldLaterRuleLines(later)).toBe(
      `\n  later rule ${ruleId} (said 2026-12-08T00:00:00.000Z) contradicts it: "Every change gets two reviews.", against "Every change gets one review."`,
    );
  });

  it.each([[[]], [undefined]])("says the rule is unknown when %j names none", (laterRules) => {
    const { laterRules: _named, ...rest } = later;
    const entry: HeldCapture = laterRules === undefined ? rest : { ...rest, laterRules };
    expect(instruction(entry)).toContain("is unknown");
    expect(heldLaterRuleLines(entry)).toContain("later rule: unknown");
  });

  it("says nothing of later rules for a rule held for another reason", () => {
    expect(heldLaterRuleLines(held)).toBe("");
    expect(instruction(held)).not.toContain("later rule");
  });
});
