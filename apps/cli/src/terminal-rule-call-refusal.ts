// ADR-0743, the `tool_call` point: the pre-tool hook refuses a call an owner rule's profile denies
// by its exact check text, names the rule in the reason, and records the refusal as the rule's
// `tool_call` result for the day's report. Only an agent's session is refused: a session no launch
// record names is the owner's or unmanaged, and Lervo never holds it.
import {
  knowledgeRuleCallRefusal,
  knowledgeRuleCallRefusalText,
  sha256,
  type KnowledgeRuleCallDenialRule,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { followedPath, recordOwnerRulePointResult } from "@lervo/repository-knowledge-runtime";

import type { SessionAgentLookup } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_HOOK_LIMITS, type TerminalHookLimits } from "./terminal-hook-limits.js";

/**
 * What the hook read of one call for the denials: the paths its structured fields name, or null
 * when that failed. No denial reads the call's command text (ADR-0808).
 */
export interface TerminalRuleCallInput {
  /** Every absolute path the call names, from the provider's reading, or null when it failed. */
  namedPaths: readonly string[] | null;
  home: string;
}

/**
 * The deny reason for the first rule whose `tool_call` denial refuses the call, after recording
 * the refusal; null when no rule refuses it or the session is not an agent's. A record that cannot
 * be written in time is named in the reason, so the miss stays visible (owner rule
 * `rule_71ba2fb394f82b0827829cd2`).
 */
export async function refuseRuleDeniedCall(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agent: SessionAgentLookup;
  rules: readonly KnowledgeRuleCallDenialRule[];
  call: TerminalRuleCallInput;
  now: Date;
  /** Its `refusalRecord` bounds the record; the call is refused whether or not it is written. */
  limits?: TerminalHookLimits;
}): Promise<string | null> {
  if (input.agent.status !== "agent") return null;
  const refusal = knowledgeRuleCallRefusal(input.rules, {
    namedPaths: input.call.namedPaths,
    home: input.call.home,
    realPath: followedPath,
  });
  if (refusal === null) return null;
  const agentId = input.agent.agent.agentId;
  const recorded = await withinTerminalDeadline(
    performance.now() + (input.limits ?? TERMINAL_HOOK_LIMITS).refusalRecord,
    "rule_call_refusal_record",
    async () => {
      await recordOwnerRulePointResult(input.evidenceRoot, {
        at: input.now.toISOString(),
        ruleId: refusal.ruleId,
        point: "tool_call",
        outcome: "refused",
        check: refusal.check,
        provider: input.provider,
        sessionDigest: sha256(input.providerSessionId),
        agentId,
      });
      return true;
    },
  ).catch(() => false);
  return knowledgeRuleCallRefusalText(refusal, recorded);
}
