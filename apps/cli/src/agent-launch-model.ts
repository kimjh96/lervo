// The model and effort an agent's hosted session launches with (ADR-0647).
import { type HostedEffort, type HostedSessionAdapter } from "@lervo/adapter-contract";
import { agentModel, listAgents } from "@lervo/agent-workforce";

import { CommandFailure } from "./command-error-output.js";

/**
 * The launch's `model` and `effort` for the agent `agentId`: its own choice, or its role's, in the
 * provider's names. Nothing when no agent runs the session, the agent is unknown, or the provider
 * cannot be told which model to run, so its own default runs. Every hosted launch of an agent asks
 * here first, so an agent whose role does not resolve fails with `agent_role_unresolved` and no
 * session starts for it (ADR-0674).
 */
export async function agentLaunchModel(
  repositoryRoot: string,
  agentId: string | undefined,
  adapter: HostedSessionAdapter,
): Promise<{ model?: string; effort?: HostedEffort }> {
  if (agentId === undefined) return {};
  const agents = await listAgents(repositoryRoot, { readOnly: true }).catch(() => []);
  const agent = agents.find((candidate) => candidate.agentId === agentId);
  if (agent?.roleResolution !== undefined)
    throw new CommandFailure(
      "agent_role_unresolved",
      `${agent.displayName}'s role does not resolve in this project, so no session starts for it.`,
      { agentId },
    );
  if (agent === undefined || adapter.models === undefined) return {};
  const chosen = agentModel(agent);
  // `auto` names no effort, so the provider runs at its own: Claude Code without `--effort`.
  return {
    model: adapter.models[chosen.tier].model,
    ...(chosen.effort === "auto" ? {} : { effort: chosen.effort }),
  };
}
