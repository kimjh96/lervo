// ADR-0719: a session start whose part handlers carry the owner rules that apply to every action
// counts those rules as delivered, so no later call of the session sends them again.
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import {
  buildRepositoryRuleSet,
  repositoryRulePartCharacters,
  repositoryRuleSetParts,
} from "@lervo/repository-knowledge";

import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

/**
 * ADR-0719: the rules that apply to every action that a session start's part handlers carry, as
 * delivered to the session and recorded with this start, so no later call sends them again. The
 * parts are cut from the same rules as the handlers cut them; a rule whose text differs from what
 * a handler read is sent again, as any changed rule is.
 */
export async function recordCarriedParts(
  carried: { count: number; characterLimit: number },
  rules: DeliverableKnowledgeRules,
  session: TerminalKnowledgeSession,
  record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>,
): Promise<TerminalKnowledgeSession> {
  const set = buildRepositoryRuleSet(rules, rules.rules);
  const parts = repositoryRuleSetParts(
    set.rules,
    repositoryRulePartCharacters(carried.characterLimit),
  );
  const carriedRules = parts.slice(0, carried.count).flat();
  if (carriedRules.length === 0) return session;
  const delivered = { ...session.delivered };
  for (const rule of carriedRules) delivered[rule.ruleId] = rule.contentHash;
  const ruleIds = carriedRules.map((rule) => rule.ruleId);
  return record({
    session: { ...session, delivered },
    trigger: "session_start",
    decision: "context",
    selectedRuleIds: ruleIds,
    loadedRuleIds: ruleIds,
    omittedRules: [],
    outputCharacters: carriedRules.reduce((sum, rule) => sum + rule.block.length, 0),
  });
}
