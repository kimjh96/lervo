// ADR-0738, "Against which rules": the rules a turn selected. The built set of rules for every
// action holds the rules placed in `every_reply` and the rules with no narrower scope not yet
// placed; the rules the turn's writes selected come from its running turn file, as
// `knowledge.turn.rules_checked` will record them; and the rules its consequential actions and
// writes select by scope, as delivery selects them before each call, come from the store.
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

export const defaultTurnJudgmentRulePorts: TurnJudgmentRulePorts = {
  repositoryWide: async ({ evidenceRoot, executionRoot, now }) => {
    const { set } = await loadRepositoryRuleSet({
      evidenceRoot,
      executionRoot,
      hook: "turn_judgment",
      now,
      record: false,
    });
    return (
      set?.rules.map(({ ruleId, contentHash, block }) => ({ ruleId, contentHash, text: block })) ??
      null
    );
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
};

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
  const [wide, written] = await Promise.all([
    ports.repositoryWide(input).catch(() => null),
    input.earlierTurn === true ? Promise.resolve([]) : ports.writesSelected(input),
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
