import { listAgents } from "@lervo/agent-workforce";
import { recordEffectNotice } from "@lervo/project";
import { sha256 } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { commandProviderSession, lookUpSessionAgent, type SessionAgent } from "./session-agent.js";

/**
 * The agent calling a memory command: only an agent, as itself, from its own session (ADR-0693).
 * The command's provider session must have a launch record naming an agent, and `LERVO_AGENT_ID`
 * must name the same one (`agent_not_caller`); the owner's terminal has no such record. `--agent`
 * may only repeat that agent. An unreadable record file refuses with its own reason instead of
 * being taken for no record. The agent must be registered in the project.
 */
export async function callerAgent(
  named: string | undefined,
  root: string,
  environment: NodeJS.ProcessEnv,
): Promise<SessionAgent> {
  const refuse = (message: string): never => {
    throw new CommandFailure("agent_not_caller", message);
  };
  const session = commandProviderSession(environment);
  const resolved =
    session === null
      ? ({ status: "none" } as const)
      : await lookUpSessionAgent(session.provider, session.providerSessionId, environment);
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
  return resolved.agent;
}

/**
 * Refuses any caller but the owner's own terminal (`owner_only`): a session whose launch record
 * names an agent, or that carries `LERVO_AGENT_ID`, acts as an agent. Turning memory into an owner
 * rule, or retiring entries, is the owner's act alone (ADR-0693). An unreadable record file
 * refuses with its own reason instead of being taken for the owner's terminal.
 */
export async function requireOwnerTerminal(environment: NodeJS.ProcessEnv): Promise<void> {
  const refuse = (): never => {
    throw new CommandFailure(
      "owner_only",
      "Only the owner runs this, from their own terminal; an agent session cannot.",
    );
  };
  if ((environment.LERVO_AGENT_ID ?? "") !== "") refuse();
  const session = commandProviderSession(environment);
  if (session === null) return;
  const resolved = await lookUpSessionAgent(
    session.provider,
    session.providerSessionId,
    environment,
  );
  if (resolved.status === "unreadable")
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo cannot read its launch records, so it cannot tell whether this session is an agent's.",
    );
  if (resolved.status === "agent") refuse();
}

/**
 * Names an owner-only act on memory in the after-the-fact notice, with the provider session it
 * ran from, if any. `requireOwnerTerminal` refuses only sessions it can recognise as an agent's,
 * so the owner sees every such act afterwards rather than trusting the check alone.
 */
export async function noticeOwnerAct(
  root: string,
  environment: NodeJS.ProcessEnv,
  act: { kind: "promote" | "retire"; itemId: string; undo: string },
): Promise<void> {
  const session = commandProviderSession(environment);
  const digest = session === null ? null : sha256(session.providerSessionId);
  const now = new Date().toISOString();
  await recordEffectNotice(root, {
    noticeId: `agent_memory_${act.kind}:${act.itemId}:${now}`,
    occurredAt: now,
    effect: act.kind === "promote" ? "agent_memory_promoted" : "agent_memory_retired",
    targets: digest === null ? [act.itemId] : [act.itemId, digest],
    reason: `lervo agent memory ${act.kind} ${act.itemId} ran from ${digest === null ? "a terminal with no provider session" : `provider session ${digest.slice(0, 19)}`}; the owner-terminal check refuses only sessions it recognises as an agent's`,
    crossCheck: { reviewers: ["owner terminal check, best effort"], verdict: "passed" },
    undo: act.undo,
  });
}
