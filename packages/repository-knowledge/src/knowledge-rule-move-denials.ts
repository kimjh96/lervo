// ADR-0743, the `work_record` point: a check Lervo runs on a `lervo work` move before it is
// written, that refuses the move. A rule's profile names one by its exact check text, as a
// `tool_call` point names a call denial; any other `work_record` check names no refusal. Nothing
// here reads files, the store, or the clock.

/** The move denials Lervo implements, each named in a profile as `deny <name>`. */
export const KNOWLEDGE_RULE_MOVE_DENIALS = ["codex_implementation"] as const;
export type KnowledgeRuleMoveDenialName = (typeof KNOWLEDGE_RULE_MOVE_DENIALS)[number];

export type KnowledgeRuleMoveDenial =
  /** Work other than a review given to an agent whose registry provider is Codex. */
  { name: "codex_implementation" };

const DENIAL = /^deny (codex_implementation)$/u;

/**
 * The move denial a `work_record` check names, null for a check that names none, or `invalid` for
 * one written as a denial Lervo does not implement, which a profile refuses.
 */
export function knowledgeRuleMoveDenial(check: string): KnowledgeRuleMoveDenial | null | "invalid" {
  if (!check.startsWith("deny ")) return null;
  const named = DENIAL.exec(check);
  return named === null ? "invalid" : { name: named[1] as KnowledgeRuleMoveDenialName };
}

/** What `lervo work` knows of one move that gives work to an agent. */
export interface KnowledgeRuleMoveFacts {
  /** `assign` creates the work; `hand` gives existing work to another worker. */
  move: "assign" | "hand";
  /** The receiver's provider in the agent registry, or null when Lervo could not read it. */
  receiverProvider: "codex" | "claude" | "any" | null;
  /** Whether the work is a review of other work, as `--reviews` makes it. */
  review: boolean;
  /**
   * The provider of the conversation the work goes to, where the receiver runs it: the one
   * `lervo workspace start --provider` names, or the one the conversation's lead session was
   * launched on, which a joining agent runs on too. Null when Lervo could not read it.
   */
  sessionProvider: string | null;
}

/**
 * What the move does that `denial` refuses, or null when it does nothing the denial covers. A
 * receiver or a conversation provider Lervo could not read is refused with that reason, never let
 * pass unchecked (owner rule `rule_71ba2fb394f82b0827829cd2`).
 */
export function knowledgeRuleMoveBreach(
  denial: KnowledgeRuleMoveDenial,
  facts: KnowledgeRuleMoveFacts,
): string | null {
  switch (denial.name) {
    case "codex_implementation": {
      if (facts.review) return null;
      const verb = facts.move === "assign" ? "gives" : "hands";
      if (facts.sessionProvider === "codex")
        return `it ${verb} work other than a review in a conversation that runs on codex`;
      if (facts.receiverProvider === "codex")
        return `it ${verb} work other than a review to an agent whose provider is codex`;
      if (facts.sessionProvider === null)
        return `Lervo could not read the provider of the conversation the work goes to, so it cannot tell it ${verb} work other than a review away from Codex`;
      // The receiver runs the work on the conversation's provider, so an `any` agent in a
      // conversation that does not run on Codex does not either.
      return facts.receiverProvider === null
        ? `Lervo could not read the receiver's provider, so it cannot tell it ${verb} work other than a review to Codex`
        : null;
    }
  }
}

/**
 * Whether `denial` checks the move at all, so that a move it lets pass keeps the rule that names
 * it: `codex_implementation` checks every move that gives work other than a review.
 */
export function knowledgeRuleMoveChecked(
  denial: KnowledgeRuleMoveDenial,
  facts: KnowledgeRuleMoveFacts,
): boolean {
  switch (denial.name) {
    case "codex_implementation":
      return !facts.review;
  }
}

/** Whether some denial Lervo implements checks the move, so the rules are read for it. */
export function knowledgeRuleMoveCheckable(facts: KnowledgeRuleMoveFacts): boolean {
  return KNOWLEDGE_RULE_MOVE_DENIALS.some((name) => knowledgeRuleMoveChecked({ name }, facts));
}

/** A rule whose `work_record` point may name a move denial, as `lervo work` reads rules in force. */
export interface KnowledgeRuleMoveDenialRule {
  ruleId: string;
  title: string | null;
  enforcement?: { points: readonly { point: string; check: string }[] } | null;
}

/**
 * Whether some denial Lervo implements would refuse the move if a rule named it. A move none would
 * refuse needs no rule read; one that some would, `lervo work` refuses when it cannot read the
 * rules, since it cannot tell that none names that denial.
 */
export function knowledgeRuleMoveDeniable(facts: KnowledgeRuleMoveFacts): boolean {
  return KNOWLEDGE_RULE_MOVE_DENIALS.some(
    (name) => knowledgeRuleMoveBreach({ name }, facts) !== null,
  );
}

/**
 * The first rule, in the order given, whose `work_record` denial refuses the move, with what the
 * move does that breaks it; null when none does.
 */
export function knowledgeRuleMoveRefusal(
  rules: readonly KnowledgeRuleMoveDenialRule[],
  facts: KnowledgeRuleMoveFacts,
): { ruleId: string; title: string | null; check: string; breach: string } | null {
  for (const rule of rules)
    for (const point of rule.enforcement?.points ?? []) {
      if (point.point !== "work_record") continue;
      const denial = knowledgeRuleMoveDenial(point.check);
      if (denial === null || denial === "invalid") continue;
      const breach = knowledgeRuleMoveBreach(denial, facts);
      if (breach !== null)
        return { ruleId: rule.ruleId, title: rule.title, check: point.check, breach };
    }
  return null;
}

/**
 * The rules, with the check text, whose `work_record` denial checked the move and let it pass, in
 * the order given; the move keeps each of them. Empty when some denial refuses the move.
 */
export function knowledgeRuleMoveKept(
  rules: readonly KnowledgeRuleMoveDenialRule[],
  facts: KnowledgeRuleMoveFacts,
): { ruleId: string; check: string }[] {
  if (knowledgeRuleMoveRefusal(rules, facts) !== null) return [];
  const kept: { ruleId: string; check: string }[] = [];
  for (const rule of rules)
    for (const point of rule.enforcement?.points ?? []) {
      if (point.point !== "work_record") continue;
      const denial = knowledgeRuleMoveDenial(point.check);
      if (denial !== null && denial !== "invalid" && knowledgeRuleMoveChecked(denial, facts))
        kept.push({ ruleId: rule.ruleId, check: point.check });
    }
  return kept;
}

/** The refusal `lervo work` prints: the rule, what the move did, and that no record changed. */
export function knowledgeRuleMoveRefusalText(
  refusal: NonNullable<ReturnType<typeof knowledgeRuleMoveRefusal>>,
  recorded: boolean,
): string {
  return [
    `Refused by owner rule ${refusal.ruleId}${refusal.title === null ? "" : ` (${refusal.title})`}: ${refusal.breach}.`,
    `No work was given (${refusal.check}).`,
    recorded
      ? "Lervo recorded the refusal as this rule's work_record result."
      : "Lervo could not record the refusal; the move was refused all the same.",
  ].join(" ");
}
