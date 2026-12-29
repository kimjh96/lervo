// ADR-0719: the rules a session start's part handlers printed count as delivered only by the
// evidence each part left. The session's next delivery takes that evidence, records the rules as
// loaded at the start, and keeps each one's printed content hash, so a rule that changed since,
// or that no part printed, is sent in full by that delivery.
import {
  KNOWLEDGE_NAMED_DELIVERY,
  knowledgeRuleBlock,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { terminalContextEpochOffset } from "./terminal-context-epoch.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { takeRulePartEvidence } from "./terminal-rule-part-evidence.js";

export async function recordCarriedRuleParts(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
}): Promise<TerminalKnowledgeSession> {
  const offset = await terminalContextEpochOffset(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
    input.session.contextStartedAt,
  );
  if (offset === null) return input.session;
  const printed = await takeRulePartEvidence({ ...input, transcriptOffset: offset }).catch(
    () => [],
  );
  if (printed.length === 0) return input.session;
  const delivered = { ...input.session.delivered };
  for (const rule of printed)
    delivered[rule.ruleId] = rule.named
      ? `${KNOWLEDGE_NAMED_DELIVERY}${rule.contentHash}`
      : rule.contentHash;
  const session = { ...input.session, delivered };
  const loaded = printed.filter((rule) => !rule.named);
  const current = new Map(input.rules.rules.map((rule) => [rule.ruleId, rule]));
  return input.record({
    session,
    trigger: "session_start",
    decision: "context",
    selectedRuleIds: printed.map((rule) => rule.ruleId),
    loadedRuleIds: loaded.map((rule) => rule.ruleId),
    omittedRules: printed
      .filter((rule) => rule.named)
      .map((rule) => ({ itemId: rule.ruleId, reason: "character_limit" as const })),
    outputCharacters: loaded.reduce((sum, rule) => {
      const profile = current.get(rule.ruleId);
      return sum + (profile === undefined ? 0 : knowledgeRuleBlock(profile).length);
    }, 0),
    ruleForms: printed.map((rule) => ({ ruleId: rule.ruleId, form: rule.named ? "id" : "full" })),
    transcriptOffset: offset,
  });
}
