// Which agent session a hook or command acts for (ADR-0687, delivery, "Enforcement points"). The
// provider names its session: in the hook's input, and in every command the session runs, so a
// Git hook a commit starts inherits it. Lervo's hosted launch record of that session names its
// agent, as the claim handler reads it. A command running in the session's own process may also
// carry the agent Lervo started it as. A session with neither is a person's, or one Lervo cannot
// identify: recorded, never held.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const MAXIMUM_SESSION_CHARACTERS = 512;

/** The Lervo agent a session runs as, from its environment, or null for the owner's own terminal. */
export function knowledgeAgentId(environment: NodeJS.ProcessEnv): string | null {
  const agentId = environment.LERVO_AGENT_ID;
  return agentId !== undefined && AGENT_ID.test(agentId) ? agentId : null;
}

/** The provider session a command runs in, or null when none or more than one names itself. */
export function knowledgeProviderSession(
  environment: NodeJS.ProcessEnv,
): { provider: TerminalIntegrationProvider; providerSessionId: string } | null {
  const named = PROVIDER_SESSION_VARIABLES.flatMap(([provider, variable]) => {
    const value = environment[variable];
    return value === undefined ? [] : [{ provider, providerSessionId: value }];
  });
  // A provider started inside another inherits the outer session as well, so two name nothing.
  if (named.length !== 1) return null;
  const only = named[0]!;
  return only.providerSessionId.trim() === "" ||
    only.providerSessionId.length > MAXIMUM_SESSION_CHARACTERS
    ? null
    : only;
}

export interface KnowledgeIdentityPorts {
  /** The agent Lervo's hosted launch record of a provider session names, or null. */
  launchedAgent(providerSessionId: string): Promise<string | null>;
}

export const defaultKnowledgeIdentityPorts: KnowledgeIdentityPorts = {
  launchedAgent: (providerSessionId) =>
    latestHostedLaunchOfSession(hostedLaunchRecordsPath(), providerSessionId).then(
      (launch) => launch?.agentId ?? null,
      () => null,
    ),
};

/**
 * The agent of a provider session, as a pre-tool hook finds it: only its hosted launch record. A
 * hook the resident context server answers runs in the server's process, whose environment is not
 * the session's, so the hook never reads the agent from it.
 */
export async function launchedKnowledgeAgent(
  providerSessionId: string,
  ports: KnowledgeIdentityPorts = defaultKnowledgeIdentityPorts,
): Promise<string | null> {
  const agentId = await ports.launchedAgent(providerSessionId);
  return agentId !== null && AGENT_ID.test(agentId) ? agentId : null;
}

export interface KnowledgeSessionIdentity {
  agentId: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
}

/**
 * The agent session a command runs for, from its own environment: the provider session it names,
 * and that session's launched agent, or else the agent Lervo started the command's process as.
 * Null when Lervo cannot identify an agent session.
 */
export async function knowledgeSessionIdentity(
  environment: NodeJS.ProcessEnv,
  ports: KnowledgeIdentityPorts = defaultKnowledgeIdentityPorts,
): Promise<KnowledgeSessionIdentity | null> {
  const session = knowledgeProviderSession(environment);
  if (session === null) return null;
  const agentId =
    (await launchedKnowledgeAgent(session.providerSessionId, ports)) ??
    knowledgeAgentId(environment);
  return agentId === null ? null : { agentId, ...session };
}
