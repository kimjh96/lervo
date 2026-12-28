// ADR-0738, "Against which rules": the rules a turn selected. The built set of rules for every
// action holds the rules placed in `every_reply`, the rules with no narrower scope not yet
// placed, and the narrower rules judged in the agent's words (ADR-1050); the rules the turn's
// writes selected come from its running turn file, as `knowledge.turn.rules_checked` will record
// them; and the narrower rules come from the store:
// every one of them once the turn made a call that is not only a file tool's, since what such a
// call does is not read from its text, and otherwise those its file tools' writes select by path.
// ADR-0743: of those, the judge receives a rule with a `turn_words` point in every turn, a rule
// checked through a `tool_call` point only in a turn whose calls or writes delivered it, and no
// rule whose profile has neither.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleInForce,
  knowledgeRuleJudgedAtStop,
  knowledgeRuleRepositoryWide,
  knowledgeRuleWordsJudged,
  knowledgeScopeMatch,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleEnforcement,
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
   * The full text of the named rules in force, and of the narrower rules `triggers` select by scope,
   * or of every narrower rule when `everyRule`; null when the store cannot be read.
   */
  named(input: {
    evidenceRoot: string;
    executionRoot: string;
    ruleIds: readonly string[];
    triggers: readonly KnowledgeDeliveryTrigger[];
    everyRule: boolean;
  }): Promise<{ named: TurnJudgmentRule[]; scoped: TurnJudgmentRule[] } | null>;
  /**
   * Each rule's enforcement profile for its current text, null for a rule with none; null when
   * the store cannot be read, and then every selected rule is sent as before ADR-0743.
   */
  enforcement(input: {
    evidenceRoot: string;
    executionRoot: string;
  }): Promise<Map<string, KnowledgeRuleEnforcement | null> | null>;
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
      knowledgeRuleInForce(rule.state) &&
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
        named: rules
          .filter((rule) => wanted.has(rule.ruleId) && knowledgeRuleInForce(rule.state))
          .map(subject),
        scoped: rulesSelectedBy(rules, triggers, everyRule).map(subject),
      };
    } finally {
      await storage.close().catch(() => undefined);
    }
  },
  enforcement: async ({ evidenceRoot, executionRoot }) => {
    const storage = await openReadOnlyKnowledgeStoreStorage(evidenceRoot).catch(() => null);
    if (storage === null) return null;
    try {
      const { rules } = await readDeliverableKnowledgeRules(storage, executionRoot);
      return new Map(rules.map((rule) => [rule.ruleId, rule.enforcement ?? null]));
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
 * ADR-0852, section 4: the rules a tool call's line check judges the agent's words against: every
 * rule in force, for every action or narrower, whose profile has a `turn_words` point, whatever
 * other points it has. Every session holds these rules in full from its start (ADR-1050). A stretch
 * does not show the turn's earlier calls, so no narrower rule is left to the `Stop` for what the
 * stretch lacks. Null when the rules or their profiles cannot be read, since words are never
 * checked against part of their rules.
 */
export async function turnWordsRules(
  input: { evidenceRoot: string; executionRoot: string; now: Date },
  ports: Pick<
    TurnJudgmentRulePorts,
    "repositoryWide" | "named" | "enforcement"
  > = defaultTurnJudgmentRulePorts,
): Promise<TurnJudgmentRule[] | null> {
  const [wide, narrower, enforcement] = await Promise.all([
    ports.repositoryWide(input).catch(() => null),
    ports.named({ ...input, ruleIds: [], triggers: [], everyRule: true }).catch(() => null),
    ports.enforcement(input).catch(() => null),
  ]);
  if (wide === null || narrower === null || enforcement === null) return null;
  // The set for every action also holds what a narrower rule may repeat; its entry is the one that
  // carries the language it fixes.
  const byId = new Map([...narrower.scoped, ...wide].map((rule) => [rule.ruleId, rule]));
  return [...byId.values()].filter((rule) =>
    knowledgeRuleWordsJudged(enforcement.get(rule.ruleId)),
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
  const [wide, written, enforcement] = await Promise.all([
    ports.repositoryWide(input).catch(() => null),
    ports.writesSelected(input),
    ports.enforcement(input).catch(() => null),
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
  // What the turn's calls and writes delivered, which a `tool_call` point brings to the judge: the
  // rules they selected by scope, and, once the turn made any call or write, every rule for every
  // action, since delivery gives those to each call without a scope selecting them.
  const acted = everyRule || triggers.length > 0 || written.length > 0;
  const delivered = new Set([
    ...written,
    ...read.scoped.map((rule) => rule.ruleId),
    ...(acted ? wide.map((rule) => rule.ruleId) : []),
  ]);
  const chosen = new Set(
    [...wide.map((rule) => rule.ruleId), ...delivered].filter(
      (ruleId) =>
        enforcement === null ||
        knowledgeRuleJudgedAtStop(enforcement.get(ruleId), delivered.has(ruleId)),
    ),
  );
  const selected = [...byId.values()]
    .filter((rule) => chosen.has(rule.ruleId))
    .sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1));
  return { selected, byId };
}
