// Which agent session a hook or command acts for (ADR-0687, delivery, "Enforcement points"). Only
// the session's hosted launch record names its agent (ADR-0696 part 1): the provider names its
// session in a hook's input and in every command the session runs, and `session-agent.ts` reads
// the record. An environment's `LERVO_AGENT_ID` alone names no one. A session with no agent is a
// person's or one Lervo cannot identify, and is never held. Records that do not read leave an AI's
// session unknown: its action is refused, and never recorded as a person's. A command that names no
// provider session, as in a person's own terminal, reads no record and so is never refused for one.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { lookUpCommandSessionAgent, lookUpSessionAgent } from "./session-agent.js";

/**
 * Who a gate check acts for: an `agent` session, `none` (a person, or a session no record names),
 * or `unreadable`, when the launch records that would say do not read.
 */
export type KnowledgeGateIdentity =
  | {
      readonly status: "agent";
      readonly agentId: string;
      readonly provider: TerminalIntegrationProvider;
      readonly providerSessionId: string;
    }
  | { readonly status: "none" }
  | { readonly status: "unreadable" };

/**
 * The agent session a command runs for, from the provider sessions its environment names, as
 * `lookUpCommandSessionAgent` reads them. A provider started inside another names both sessions;
 * the one whose record names an agent is the command's.
 */
export async function knowledgeCommandIdentity(
  environment: NodeJS.ProcessEnv,
): Promise<KnowledgeGateIdentity> {
  const found = await lookUpCommandSessionAgent(environment).catch(
    () => ({ status: "unreadable" }) as const,
  );
  if (found.status !== "agent") return found;
  return {
    status: "agent",
    agentId: found.agent.agentId,
    provider: found.session.provider,
    providerSessionId: found.session.providerSessionId,
  };
}

/**
 * The agent a provider session's launch record names, for a session named by `--session`. Records
 * that do not read name no agent here.
 */
export async function launchedKnowledgeAgent(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const lookup = await lookUpSessionAgent(provider, providerSessionId, environment).catch(
    () => ({ status: "unreadable" }) as const,
  );
  return lookup.status === "agent" ? lookup.agent.agentId : null;
}
