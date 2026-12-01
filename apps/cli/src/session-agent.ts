// The agent a provider session runs as (ADR-0696 part 1): only the session's hosted launch record
// names it. A hook the resident context server answers runs with the server's environment, which
// may name whichever agent started that server, and a command's environment is the caller's own,
// so neither `LERVO_AGENT_ID` alone identifies the agent.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import {
  conversationOf,
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
} from "./hosted-launch-records.js";
import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;

export interface SessionAgent {
  readonly agentId: string;
  /** The conversation the session works in, or null when its record names none. */
  readonly conversationId: string | null;
}

/**
 * What the launch records say of one session. `none` is only a readable answer: the file is
 * absent, or it reads and holds no record of the session, or one naming no agent. `unreadable`
 * is the file that does not read, or the session's own newest record that is malformed: the
 * session may be an agent's, so nothing about it may pass as checked.
 */
export type SessionAgentLookup =
  | { readonly status: "agent"; readonly agent: SessionAgent }
  | { readonly status: "none" }
  | { readonly status: "unreadable" };

/** The agent of a provider session from its launch record, read strictly. */
export async function lookUpSessionAgent(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SessionAgentLookup> {
  const file = await readPrivateJsonFile(
    hostedLaunchRecordsPath(environment),
    HOSTED_LAUNCH_FILE_BYTES,
  );
  if (file.status === "absent") return { status: "none" };
  const records =
    file.status === "read" ? (file.value as { records?: unknown } | null)?.records : null;
  if (!Array.isArray(records)) return { status: "unreadable" };
  const own = records.findLast(
    (record: unknown) =>
      (record as { sessionId?: unknown } | null)?.sessionId === providerSessionId &&
      (record as { provider?: unknown }).provider === provider,
  ) as unknown;
  if (own === undefined) return { status: "none" };
  if (!isHostedLaunchRecord(own)) return { status: "unreadable" };
  if (own.agentId === undefined) return { status: "none" };
  if (typeof own.agentId !== "string" || !AGENT_ID.test(own.agentId))
    return { status: "unreadable" };
  const conversation = conversationOf(own);
  return {
    status: "agent",
    agent: {
      agentId: own.agentId,
      conversationId: WORKSPACE_ID.test(conversation) ? conversation : null,
    },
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
