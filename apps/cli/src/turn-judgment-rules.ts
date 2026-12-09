// ADR-0738, "Against which rules": the rules a turn selected. The built set of rules for every
// action holds the rules placed in `every_reply` and the rules with no narrower scope not yet
// placed; the rules the turn's writes selected come from its running turn file, as
// `knowledge.turn.rules_checked` will record them; and the narrower rules come from the store:
// every one of them once the turn made a call that is not only a file tool's, since what such a
// call does is not read from its text, and otherwise those its file tools' writes select by path.
// ADR-0798: the judge receives every one of them, whatever points its enforcement profile names. A
// point adds a check where it runs and never takes a rule from the turn judge, and a rule the turn
// gave no occasion to break is judged `kept`.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
  knowledgeScopeMatch,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
  type OwnerRuleTurnSubject,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { loadRepositoryRuleSet } from "./terminal-repository-rule-set.js";
import { runningTurnRuleIds } from "./terminal-turn-rules-record.js";

/** A rule the judgment is given, with the content hash the record keeps. */
export interface TurnJudgmentRule extends OwnerRuleTurnSubject {
  contentHash: string;
  /**
   * The conversation language a rule placed in `every_reply` fixes. ADR-0770: a break of it is
   * counted and never held, since the message that broke it is already shown.
   */
  fixedLanguage?: string;
}

/** The ports a selection reads; tests replace them. */
export interface TurnJudgmentRulePorts {
  repositoryWide(input: {
    evidenceRoot: string;
    executionRoot: string;
    now: Date;
  }): Promise<TurnJudgmentRule[] | null>;
  writesSelected(input: {
    evidenceRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
  }): Promise<string[]>;
  /**
   * The full text of the named rules, and of the narrower rules `triggers` select by scope, or of
   * every narrower rule when `everyRule`; null when the store cannot be read.
   */
  named(input: {
    evidenceRoot: string;
    executionRoot: string;
    ruleIds: readonly string[];
    triggers: readonly KnowledgeDeliveryTrigger[];
    everyRule: boolean;
  }): Promise<{ named: TurnJudgmentRule[]; scoped: TurnJudgmentRule[] } | null>;
}

const ACTOR = { role: null, phase: null } as const;
const subject = (rule: KnowledgeRuleProfile): TurnJudgmentRule => ({
  ruleId: rule.ruleId,
  contentHash: rule.contentHash,
  text: knowledgeRuleBlock(rule),
});

/**
 * The narrower rules in force that any of `triggers` selects, as delivery selects them, or all of
 * them when `everyRule`.
 */
export function rulesSelectedBy(
  rules: readonly KnowledgeRuleProfile[],
  triggers: readonly KnowledgeDeliveryTrigger[],
  everyRule = false,
): KnowledgeRuleProfile[] {
  return rules.filter(
    (rule) =>
      rule.state !== "superseded" &&
      rule.state !== "retired" &&
      !knowledgeRuleRepositoryWide(rule) &&
      (everyRule || triggers.some((trigger) => knowledgeScopeMatch(rule, trigger, ACTOR) !== null)),
  );
}

/**
 * The rules for every action as the judgment is given them, each keeping the conversation
 * language it fixes, which tells the hold what it only counts (ADR-0770).
 */
export function turnJudgmentSubjects(
  rules: readonly { ruleId: string; contentHash: string; block: string; fixedLanguage?: string }[],
): TurnJudgmentRule[] {
  return rules.map(({ ruleId, contentHash, block, fixedLanguage }) => ({
    ruleId,
    contentHash,
    text: block,
    ...(fixedLanguage === undefined ? {} : { fixedLanguage }),
  }));
}

export const defaultTurnJudgmentRulePorts: TurnJudgmentRulePorts = {
  repositoryWide: async ({ evidenceRoot, executionRoot, now }) => {
    const { set } = await loadRepositoryRuleSet({
      evidenceRoot,
      executionRoot,
      hook: "turn_judgment",
      now,
      record: false,
    });
    return set === null ? null : turnJudgmentSubjects(set.rules);
  },
  writesSelected: ({ evidenceRoot, provider, providerSessionId }) =>
    runningTurnRuleIds(evidenceRoot, provider, providerSessionId).catch(() => []),
  named: async ({ evidenceRoot, executionRoot, ruleIds, triggers, everyRule }) => {
    const storage = await openReadOnlyKnowledgeStoreStorage(evidenceRoot).catch(() => null);
    if (storage === null) return null;
    try {
      const { rules } = await readDeliverableKnowledgeRules(storage, executionRoot);
      const wanted = new Set(ruleIds);
      return {
        named: rules.filter((rule) => wanted.has(rule.ruleId)).map(subject),
        scoped: rulesSelectedBy(rules, triggers, everyRule).map(subject),
      };
    } finally {
      await storage.close().catch(() => undefined);
    }
  },
};

/**
 * The rules whose violations are counted and never held (ADR-0770), as the hold reads them: those
 * of the rules for every action that fix the conversation language. Null when the set cannot be
 * read.
 */
export async function countedOnlyRuleIds(
  input: { evidenceRoot: string; executionRoot: string; now: Date },
  ports: Pick<TurnJudgmentRulePorts, "repositoryWide"> = defaultTurnJudgmentRulePorts,
): Promise<string[] | null> {
  const wide = await ports.repositoryWide(input).catch(() => null);
  return (
    wide?.filter((rule) => rule.fixedLanguage !== undefined).map((rule) => rule.ruleId) ?? null
  );
}

/**
 * The rules the turn selected, in rule ID order, and the text of `include`, rules an earlier turn's
 * unheld violations name for the hold to quote; null when the rules cannot be read, since
 * a turn is never judged against part of what it was given.
 */
export async function turnJudgmentRules(
  input: {
    evidenceRoot: string;
    executionRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    now: Date;
    /** The writes of the turn's file tools, which select narrower rules by path. */
    triggers?: readonly KnowledgeDeliveryTrigger[];
    /** Whether the turn made a call that is not only a file tool's, which selects every narrower rule. */
    everyRule?: boolean;
    include?: readonly string[];
  },
  ports: TurnJudgmentRulePorts = defaultTurnJudgmentRulePorts,
): Promise<{ selected: TurnJudgmentRule[]; byId: Map<string, TurnJudgmentRule> } | null> {
  const [wide, written] = await Promise.all([
    ports.repositoryWide(input).catch(() => null),
    ports.writesSelected(input),
  ]);
  if (wide === null) return null;
  const byId = new Map(wide.map((rule) => [rule.ruleId, rule]));
  const triggers = input.triggers ?? [];
  const everyRule = input.everyRule ?? false;
  const missing = [...new Set([...written, ...(input.include ?? [])])].filter(
    (ruleId) => !byId.has(ruleId),
  );
  const read =
    missing.length === 0 && triggers.length === 0 && !everyRule
      ? { named: [], scoped: [] }
      : await ports.named({ ...input, ruleIds: missing, triggers, everyRule }).catch(() => null);
  if (read === null) return null;
  for (const rule of [...read.named, ...read.scoped]) byId.set(rule.ruleId, rule);
  // `include` only gives the hold a rule's text to quote; the turn is judged against the rest.
  const chosen = new Set([
    ...wide.map((rule) => rule.ruleId),
    ...written,
    ...read.scoped.map((rule) => rule.ruleId),
  ]);
  const selected = [...byId.values()]
    .filter((rule) => chosen.has(rule.ruleId))
    .sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1));
  return { selected, byId };
}
