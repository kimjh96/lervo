import { listAgents } from "@lervo/agent-workforce";

import { CommandFailure } from "./command-error-output.js";
import {
  lookUpCommandSessionAgent,
  type CommandProviderSession,
  type SessionAgent,
} from "./session-agent.js";

/**
 * The agent calling a memory command: only an agent, as itself, from its own session (ADR-0693).
 * One of the command's provider sessions must have a launch record naming an agent, and
 * `LERVO_AGENT_ID` must name the same one (`agent_not_caller`); the owner's terminal has no such
 * record. `--agent` may only repeat that agent. An unreadable record file refuses with its own
 * reason instead of being taken for no record. The agent must be registered in the project. The
 * session and conversation returned are the ones the launch record names.
 */
export async function callerAgent(
  named: string | undefined,
  root: string,
  environment: NodeJS.ProcessEnv,
): Promise<{ agent: SessionAgent; session: CommandProviderSession }> {
  const refuse = (message: string): never => {
    throw new CommandFailure("agent_not_caller", message);
  };
  const resolved = await lookUpCommandSessionAgent(environment);
  if (resolved.status === "unreadable")
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo cannot read its launch records, so it cannot tell which agent this session runs as.",
    );
  if (resolved.status === "none")
    return refuse(
      "Only an agent uses its memory, as itself, from its own session; this session has no launch record naming an agent.",
    );
  const caller = resolved.agent.agentId;
  if (environment.LERVO_AGENT_ID !== caller)
    refuse(`This session runs as ${caller}; LERVO_AGENT_ID names another agent.`);
  if (named !== undefined && named !== caller)
    refuse("An agent uses only its own memory; --agent may only name the session's agent.");
  const registered = await listAgents(root, { readOnly: true }).then(
    (agents) => agents.some((agent) => agent.agentId === caller),
    () => false,
  );
  if (!registered)
    throw new CommandFailure(
      "agent_not_registered",
      `Agent ${caller} is not registered in this project.`,
    );
  return { agent: resolved.agent, session: resolved.session };
}
