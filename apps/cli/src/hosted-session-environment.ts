// What Lervo adds to a hosted session's provider process environment: the agent whose session it
// is, the conversation and the session it works in, and the Lervo state the core that launched it
// uses, so the session's own lervo commands read the same registry and workspaces as the core.
import type { HostedLaunch } from "@lervo/adapter-contract";

import { LAUNCH_ID_VARIABLE } from "./session-prompt-evidence.js";
import { sessionLabel } from "./session-label.js";

/**
 * Lervo's state locations. A core started with any of them set launches sessions whose shells
 * would otherwise fall back to the defaults, and then see another registry than the core's.
 */
const SHARED_STATE = [
  "LERVO_USER_STATE_DIRECTORY",
  "LERVO_USER_CAPABILITY_ROOT",
  "LERVO_WORKSPACES_HOME",
] as const;

/** Who and where a hosted session is, as its environment names it. */
export interface SessionNames {
  /** The writing agent, so the session's hooks and turn evidence attribute its work. */
  readonly agentId?: string;
  /**
   * The conversation the session takes part in, so a conversation the agent starts from it is its
   * sub-conversation (ADR-0666).
   */
  readonly conversationId?: string;
  /**
   * The provider session, named only by its Lervo session label: two sessions of one agent stay
   * apart, and the provider's own session ID never leaves the host's records.
   */
  readonly session?: { readonly provider: string; readonly sessionId: string };
  /**
   * The launch whose session block the system prompt carries (ADR-0728), so the session's hooks
   * use that launch's evidence and no other's.
   */
  readonly launchId?: string;
}

/** The names of a session that writes for `agentId`, when it has one, in `conversationId`. */
export function sessionNames(
  agentId: string | undefined,
  conversationId: string,
  session: { readonly provider: string; readonly sessionId: string },
): SessionNames {
  return { ...(agentId === undefined ? {} : { agentId }), conversationId, session };
}

/**
 * The launch with the session named (Lervo ADE agents, "Participants and sessions"), and with the
 * core's Lervo state locations that are set.
 */
export function withSessionEnvironment(
  launch: HostedLaunch,
  names: SessionNames,
  core: NodeJS.ProcessEnv = process.env,
): HostedLaunch {
  const shared = Object.fromEntries(
    SHARED_STATE.flatMap((name) => {
      const value = core[name];
      return value === undefined || value.length === 0 ? [] : [[name, value]];
    }),
  );
  const { agentId, conversationId, session, launchId } = names;
  return {
    ...launch,
    environment: {
      ...launch.environment,
      ...shared,
      ...(agentId === undefined ? {} : { LERVO_AGENT_ID: agentId }),
      ...(conversationId === undefined ? {} : { LERVO_CONVERSATION_ID: conversationId }),
      ...(session === undefined
        ? {}
        : { LERVO_SESSION_LABEL: sessionLabel(session.provider, session.sessionId) }),
      ...(launchId === undefined ? {} : { [LAUNCH_ID_VARIABLE]: launchId }),
    },
  };
}
