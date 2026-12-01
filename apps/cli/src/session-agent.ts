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

/** A provider session a command runs in, named by the variable its provider sets. */
export interface CommandProviderSession {
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
}

/**
 * The agent a command runs as, from the launch record of a provider session its environment names.
 * A provider started inside another inherits the outer session's variable too (as
 * `queryOpenTerminalTurn` notes), so every named session is looked up, not only the first. The one
 * whose record names `LERVO_AGENT_ID` wins, then any that names an agent; with none, an unreadable
 * lookup stays `unreadable` and never reads as `none`.
 */
export async function lookUpCommandSessionAgent(environment: NodeJS.ProcessEnv): Promise<
  | {
      readonly status: "agent";
      readonly agent: SessionAgent;
      readonly session: CommandProviderSession;
    }
  | { readonly status: "none" }
  | { readonly status: "unreadable" }
> {
  const sessions: CommandProviderSession[] = PROVIDER_SESSION_VARIABLES.flatMap(
    ([provider, variable]) => {
      const providerSessionId = environment[variable];
      return providerSessionId === undefined || providerSessionId === ""
        ? []
        : [{ provider, providerSessionId }];
    },
  );
  const found = await Promise.all(
    sessions.map(async (session) => ({
      session,
      lookup: await lookUpSessionAgent(session.provider, session.providerSessionId, environment),
    })),
  );
  const agents = found.flatMap(({ session, lookup }) =>
    lookup.status === "agent" ? [{ session, agent: lookup.agent }] : [],
  );
  const chosen =
    agents.find(({ agent }) => agent.agentId === environment.LERVO_AGENT_ID) ?? agents[0];
  if (chosen !== undefined) return { status: "agent", ...chosen };
  return found.some(({ lookup }) => lookup.status === "unreadable")
    ? { status: "unreadable" }
    : { status: "none" };
}
