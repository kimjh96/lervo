// The rules a context holds from outside its hooks' own answers, before a delivery chooses what to
// send: those a session start's part handlers printed (ADR-0719) and those the launch put in the
// system prompt, with what it says of rules that no longer apply (ADR-0728).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  type TerminalIntegrationProvider,
  withProcessCostScope as step,
} from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { recordCarriedRuleParts } from "./terminal-carried-rule-parts.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import {
  applyLaunchCarriedRules,
  launchCarriedNothing,
  type LaunchCarriedRules,
} from "./terminal-launch-carried-rules.js";

/**
 * Marks as delivered what the context already holds. A subagent's context has neither the session
 * start's parts nor the launch's system prompt, so nothing counts as held there, and the evidence
 * stays for the session's own next call (ADR-0940).
 */
export async function applyCarriedRules(
  delivery: {
    evidenceRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    subagentId?: string;
    environment?: NodeJS.ProcessEnv;
    now: Date;
  },
  held: {
    storage: KnowledgeStoreStorage;
    rules: DeliverableKnowledgeRules;
    session: TerminalKnowledgeSession;
    /** A session start's own answer comes before its part handlers left their evidence. */
    starts: boolean;
    record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
  },
): Promise<LaunchCarriedRules> {
  if (delivery.subagentId !== undefined) return launchCarriedNothing(held.session);
  const session = held.starts
    ? held.session
    : await step("carried_rules", () => recordCarriedRuleParts({ ...delivery, ...held }));
  return step("launch_rules", () =>
    applyLaunchCarriedRules({
      ...delivery,
      ...held,
      environment: delivery.environment ?? process.env,
      session,
    }),
  );
}
