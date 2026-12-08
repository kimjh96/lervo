// ADR-0743, the `tool_call` point: the pre-tool hook refuses a call an owner rule's profile denies
// by its exact check text, names the rule in the reason, and records the refusal as the rule's
// `tool_call` result for the day's report. Only an agent's session is refused: a session no launch
// record names is the owner's or unmanaged, and Lervo never holds it.
import { realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import {
  knowledgeRuleCallRefusal,
  knowledgeRuleCallRefusalText,
  sha256,
  type KnowledgeRuleCallDenialRule,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { recordOwnerRulePointResult } from "@lervo/repository-knowledge-runtime";

import type { SessionAgentLookup } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";

/** The longest the hook waits on the record; the call is refused whether or not it is written. */
const RECORD_BUDGET_MS = 1000;

/** What the hook read of one call for the denials: where it reaches, or null when that failed. */
export interface TerminalRuleCallInput {
  /** Every absolute path the call reaches, from the provider's reading, or null when it failed. */
  namedPaths: readonly string[] | null;
  /** Whether the provider's reading classified the call; one it could not is refused by a denial. */
  classified: boolean;
  /** Code the call runs that the reading cannot see, or cannot read and names GitHub (ADR-0743). */
  githubUnread: string | null;
  home: string;
}

/**
 * Where `path` really is: its longest part that exists, before any glob segment, with its symbolic
 * links followed, and the rest as written. A part Lervo cannot look at stays as written.
 */
export function followedPath(path: string): string {
  const glob = path.search(/[*?[]/u);
  let existing = glob === -1 ? path : dirname(path.slice(0, glob + 1));
  for (;;) {
    try {
      return join(realpathSync.native(existing), relative(existing, path));
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return path;
      existing = parent;
    }
  }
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
  calls: readonly TerminalKnowledgeCall[];
  call: TerminalRuleCallInput;
  now: Date;
}): Promise<string | null> {
  if (input.agent.status !== "agent") return null;
  const refusal = knowledgeRuleCallRefusal(input.rules, {
    actions: input.call.classified
      ? input.calls.flatMap((call) => (call.kind === "action" ? [call] : []))
      : null,
    githubUnread: input.call.githubUnread,
    namedPaths: input.call.namedPaths,
    home: input.call.home,
    realPath: followedPath,
  });
  if (refusal === null) return null;
  const agentId = input.agent.agent.agentId;
  const recorded = await withinTerminalDeadline(
    performance.now() + RECORD_BUDGET_MS,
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
