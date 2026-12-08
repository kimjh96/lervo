import { describe, expect, it } from "vitest";

import {
  knowledgeRuleMoveBreach,
  knowledgeRuleMoveCheckable,
  knowledgeRuleMoveChecked,
  knowledgeRuleMoveDeniable,
  knowledgeRuleMoveDenial,
  knowledgeRuleMoveKept,
  knowledgeRuleMoveRefusal,
  knowledgeRuleMoveRefusalText,
  type KnowledgeRuleMoveFacts,
} from "../src/knowledge-rule-move-denials.js";

const facts = (extra: Partial<KnowledgeRuleMoveFacts>): KnowledgeRuleMoveFacts => ({
  move: "assign",
  receiverProvider: "codex",
  review: false,
  sessionProvider: "claude",
  ...extra,
});

const rule = (ruleId: string, check: string, point = "work_record") => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: [{ point, check }] },
});

const CODEX = { name: "codex_implementation" } as const;

describe("owner rule work_record denials (ADR-0743)", () => {
  it("reads only the move denials Lervo implements and leaves other checks alone", () => {
    expect(knowledgeRuleMoveDenial("deny codex_implementation")).toEqual(CODEX);
    expect(knowledgeRuleMoveDenial("lervo work assign checks the receiver")).toBeNull();
    expect(knowledgeRuleMoveDenial("")).toBeNull();
    // Written as a denial, a name Lervo does not implement is refused by the profile check.
    expect(knowledgeRuleMoveDenial("deny codex")).toBe("invalid");
    expect(knowledgeRuleMoveDenial("deny codex_implementation ")).toBe("invalid");
    expect(knowledgeRuleMoveDenial("deny github_review")).toBe("invalid");
  });

  it("refuses work other than a review given or handed to a Codex agent", () => {
    expect(knowledgeRuleMoveBreach(CODEX, facts({}))).toBe(
      "it gives work other than a review to an agent whose provider is codex",
    );
    expect(knowledgeRuleMoveBreach(CODEX, facts({ move: "hand" }))).toBe(
      "it hands work other than a review to an agent whose provider is codex",
    );
  });

  it("allows a review to any receiver and other work to a Claude agent", () => {
    expect(knowledgeRuleMoveBreach(CODEX, facts({ review: true }))).toBeNull();
    expect(knowledgeRuleMoveBreach(CODEX, facts({ move: "hand", review: true }))).toBeNull();
    expect(knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: "claude" }))).toBeNull();
    expect(
      knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: "any", review: true })),
    ).toBeNull();
    expect(
      knowledgeRuleMoveBreach(
        CODEX,
        facts({ receiverProvider: "any", review: true, sessionProvider: "codex" }),
      ),
    ).toBeNull();
    expect(
      knowledgeRuleMoveBreach(
        CODEX,
        facts({ receiverProvider: "claude", sessionProvider: "claude" }),
      ),
    ).toBeNull();
  });

  it("lets an any-provider agent run other work where the conversation does not run on Codex", () => {
    // The receiver runs the work on the conversation's provider, whatever its registry says.
    expect(knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: "any" }))).toBeNull();
    expect(
      knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: "any", move: "hand" })),
    ).toBeNull();
    expect(
      knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: "any", sessionProvider: "codex" })),
    ).toBe("it gives work other than a review in a conversation that runs on codex");
  });

  it("refuses other work in a conversation that runs on Codex, whoever receives it", () => {
    for (const receiverProvider of ["claude", "any", "codex", null] as const)
      expect(
        knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider, sessionProvider: "codex" })),
      ).toBe("it gives work other than a review in a conversation that runs on codex");
  });

  it("refuses a move whose receiver it could not read, never letting it pass unchecked", () => {
    expect(knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: null }))).toBe(
      "Lervo could not read the receiver's provider, so it cannot tell it gives work other than a review to Codex",
    );
    // A review is allowed to any receiver, so an unread one changes nothing.
    expect(knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider: null, review: true }))).toBe(
      null,
    );
  });

  it("refuses a move whose conversation provider it could not read, unless it is a review", () => {
    for (const receiverProvider of ["claude", "any", null] as const)
      expect(
        knowledgeRuleMoveBreach(CODEX, facts({ receiverProvider, sessionProvider: null })),
      ).toBe(
        "Lervo could not read the provider of the conversation the work goes to, so it cannot tell it gives work other than a review away from Codex",
      );
    expect(
      knowledgeRuleMoveBreach(
        CODEX,
        facts({ move: "hand", receiverProvider: "claude", sessionProvider: null }),
      ),
    ).toBe(
      "Lervo could not read the provider of the conversation the work goes to, so it cannot tell it hands work other than a review away from Codex",
    );
    // A Codex receiver is named for what is known about it.
    expect(knowledgeRuleMoveBreach(CODEX, facts({ sessionProvider: null }))).toBe(
      "it gives work other than a review to an agent whose provider is codex",
    );
    expect(
      knowledgeRuleMoveBreach(CODEX, facts({ sessionProvider: null, review: true })),
    ).toBeNull();
  });

  it("says a move is deniable only when some implemented denial could refuse it", () => {
    expect(knowledgeRuleMoveDeniable(facts({}))).toBe(true);
    expect(knowledgeRuleMoveDeniable(facts({ receiverProvider: null }))).toBe(true);
    expect(knowledgeRuleMoveDeniable(facts({ review: true }))).toBe(false);
    expect(knowledgeRuleMoveDeniable(facts({ receiverProvider: "claude" }))).toBe(false);
    expect(knowledgeRuleMoveDeniable(facts({ receiverProvider: "any" }))).toBe(false);
    expect(
      knowledgeRuleMoveDeniable(facts({ receiverProvider: "any", sessionProvider: null })),
    ).toBe(true);
    expect(
      knowledgeRuleMoveDeniable(facts({ receiverProvider: "claude", sessionProvider: "codex" })),
    ).toBe(true);
  });

  it("checks every move of work other than a review, whoever receives it", () => {
    const extras: Partial<KnowledgeRuleMoveFacts>[] = [
      {},
      { receiverProvider: "claude" },
      { receiverProvider: "any", move: "hand" },
      { receiverProvider: null, sessionProvider: null },
    ];
    for (const extra of extras) {
      expect(knowledgeRuleMoveChecked(CODEX, facts(extra))).toBe(true);
      expect(knowledgeRuleMoveCheckable(facts(extra))).toBe(true);
    }
    expect(knowledgeRuleMoveChecked(CODEX, facts({ review: true }))).toBe(false);
    expect(knowledgeRuleMoveCheckable(facts({ review: true, sessionProvider: "codex" }))).toBe(
      false,
    );
  });

  it("keeps each rule whose denial checked a move it let pass, and none when one refuses", () => {
    const rules = [
      rule("rule_a", "deny codex_implementation"),
      rule("rule_tool", "deny codex_implementation", "tool_call"),
      rule("rule_text", "assign checks the receiver"),
      rule("rule_bad", "deny codex"),
      { ruleId: "rule_none", title: null, enforcement: null },
      rule("rule_b", "deny codex_implementation"),
    ];
    const away = facts({ receiverProvider: "claude" });
    expect(knowledgeRuleMoveKept(rules, away)).toEqual([
      { ruleId: "rule_a", check: "deny codex_implementation" },
      { ruleId: "rule_b", check: "deny codex_implementation" },
    ]);
    // A review is not checked, so it keeps no rule.
    expect(knowledgeRuleMoveKept(rules, facts({ review: true }))).toEqual([]);
    // A move some rule refuses keeps none, not even another rule's.
    expect(knowledgeRuleMoveKept(rules, facts({}))).toEqual([]);
  });

  it("names the first rule whose work_record denial refuses the move", () => {
    const rules = [
      rule("rule_other_point", "deny codex_implementation", "tool_call"),
      rule("rule_text", "assign checks the receiver"),
      rule("rule_unknown", "deny codex"),
      rule("rule_55bb", "deny codex_implementation"),
      rule("rule_later", "deny codex_implementation"),
      { ruleId: "rule_none", title: null, enforcement: null },
    ];
    expect(knowledgeRuleMoveRefusal(rules, facts({}))).toEqual({
      ruleId: "rule_55bb",
      title: "Rule rule_55bb",
      check: "deny codex_implementation",
      breach: "it gives work other than a review to an agent whose provider is codex",
    });
    expect(knowledgeRuleMoveRefusal(rules, facts({ review: true }))).toBeNull();
    expect(knowledgeRuleMoveRefusal(rules.slice(0, 3), facts({}))).toBeNull();
  });

  it("says the rule, what the move did, and whether the refusal was recorded", () => {
    const refusal = knowledgeRuleMoveRefusal([rule("rule_55bb", "deny codex_implementation")], {
      move: "hand",
      receiverProvider: "codex",
      review: false,
      sessionProvider: "claude",
    })!;
    expect(knowledgeRuleMoveRefusalText(refusal, true)).toBe(
      "Refused by owner rule rule_55bb (Rule rule_55bb): it hands work other than a review to an agent whose provider is codex. No work was given (deny codex_implementation). Lervo recorded the refusal as this rule's work_record result.",
    );
    expect(knowledgeRuleMoveRefusalText({ ...refusal, title: null }, false)).toBe(
      "Refused by owner rule rule_55bb: it hands work other than a review to an agent whose provider is codex. No work was given (deny codex_implementation). Lervo could not record the refusal; the move was refused all the same.",
    );
  });
});
