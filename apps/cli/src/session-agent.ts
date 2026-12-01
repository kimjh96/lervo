// The agent a provider session runs as (ADR-0696 part 1): only the session's hosted launch record
// names it. A hook the resident context server answers runs with the server's environment, which
// may name whichever agent started that server, and a command's environment is the caller's own,
// so neither `LERVO_AGENT_ID` alone identifies the agent.
import {
  conversationOf,
  hostedLaunchOfSession,
  hostedLaunchRecordsPath,
} from "./hosted-launch-records.js";
import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;

export interface SessionAgent {
  readonly agentId: string;
  /** The conversation the session works in, or null when its record names none. */
  readonly conversationId: string | null;
}

/** The agent of a provider session from its launch record, or null for a session without one. */
export async function sessionAgentOf(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SessionAgent | null> {
  const launch = await hostedLaunchOfSession(
    hostedLaunchRecordsPath(environment),
    provider,
    providerSessionId,
  );
  if (launch?.agentId === undefined) return null;
  const conversation = conversationOf(launch);
  return {
    agentId: launch.agentId,
    conversationId: WORKSPACE_ID.test(conversation) ? conversation : null,
  };
}

/** The provider session a command runs in, from the variable its provider sets, or null. */
export function commandProviderSession(
  environment: NodeJS.ProcessEnv,
): { provider: TerminalIntegrationProvider; providerSessionId: string } | null {
  for (const [provider, variable] of PROVIDER_SESSION_VARIABLES) {
    const providerSessionId = environment[variable];
    if (providerSessionId !== undefined && providerSessionId !== "")
      return { provider, providerSessionId };
  }
  return null;
}
