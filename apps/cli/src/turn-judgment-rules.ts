// ADR-0738, "Against which rules": the rules a turn selected. The built set of rules for every
// action holds the rules placed in `every_reply` and the rules with no narrower scope not yet
// placed; the rules the turn's writes selected come from its running turn file, as
// `knowledge.turn.rules_checked` will record them; and the rules its consequential actions and
// writes select by scope, as delivery selects them before each call, come from the store.
// ADR-0743: of those, the judge receives a rule with a `turn_words` point in every turn, a rule
// checked through a `tool_call` point only in a turn whose calls or writes delivered it, and no
// rule whose profile has neither.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleJudgedAtStop,
  knowledgeRuleRepositoryWide,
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
   * The full text of the named rules, and of the narrower rules `triggers` select by scope; null
   * when the store cannot be read.
   */
  named(input: {
    evidenceRoot: string;
    executionRoot: string;
    ruleIds: readonly string[];
    triggers: readonly KnowledgeDeliveryTrigger[];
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

/** The narrower rules in force that any of `triggers` selects, as delivery selects them. */
export function rulesSelectedBy(
  rules: readonly KnowledgeRuleProfile[],
  triggers: readonly KnowledgeDeliveryTrigger[],
): KnowledgeRuleProfile[] {
  return rules.filter(
    (rule) =>
      rule.state !== "superseded" &&
      rule.state !== "retired" &&
      !knowledgeRuleRepositoryWide(rule) &&
      triggers.some((trigger) => knowledgeScopeMatch(rule, trigger, ACTOR) !== null),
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
  named: async ({ evidenceRoot, executionRoot, ruleIds, triggers }) => {
    const storage = await openReadOnlyKnowledgeStoreStorage(evidenceRoot).catch(() => null);
    if (storage === null) return null;
    try {
      const { rules } = await readDeliverableKnowledgeRules(storage, executionRoot);
      const wanted = new Set(ruleIds);
      return {
        named: rules.filter((rule) => wanted.has(rule.ruleId)).map(subject),
        scoped: rulesSelectedBy(rules, triggers).map(subject),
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
 * The rules the turn selected, in rule ID order, and the text of `include`, rules an earlier turn
 * of the session selected that are judged again with it; null when the rules cannot be read, since
 * a turn is never judged against part of what it was given.
 */
export async function turnJudgmentRules(
  input: {
    evidenceRoot: string;
    executionRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    now: Date;
    /** The turn's consequential actions and writes, which select narrower rules by scope. */
    triggers?: readonly KnowledgeDeliveryTrigger[];
    /**
     * An earlier turn of the session: the running turn file holds the current turn's writes, so
     * it selects nothing for it.
     */
    earlierTurn?: boolean;
    include?: readonly string[];
  },
  ports: TurnJudgmentRulePorts = defaultTurnJudgmentRulePorts,
): Promise<{ selected: TurnJudgmentRule[]; byId: Map<string, TurnJudgmentRule> } | null> {
  const [wide, written, enforcement] = await Promise.all([
    ports.repositoryWide(input).catch(() => null),
    input.earlierTurn === true ? Promise.resolve([]) : ports.writesSelected(input),
    ports.enforcement(input).catch(() => null),
  ]);
  if (wide === null) return null;
  const byId = new Map(wide.map((rule) => [rule.ruleId, rule]));
  const triggers = input.triggers ?? [];
  const missing = [...new Set([...written, ...(input.include ?? [])])].filter(
    (ruleId) => !byId.has(ruleId),
  );
  const read =
    missing.length === 0 && triggers.length === 0
      ? { named: [], scoped: [] }
      : await ports.named({ ...input, ruleIds: missing, triggers }).catch(() => null);
  if (read === null) return null;
  for (const rule of [...read.named, ...read.scoped]) byId.set(rule.ruleId, rule);
  // What the turn's calls and writes delivered, which a `tool_call` point brings to the judge: the
  // rules they selected by scope, and, once the turn made any call or write, every rule for every
  // action, since delivery gives those to each call without a scope selecting them.
  const acted = triggers.length > 0 || written.length > 0;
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
