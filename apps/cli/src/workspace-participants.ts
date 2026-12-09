import {
  effectiveAgentInstructions,
  listAgents,
  readAgentDefaults,
  rolePersona,
} from "@lervo/agent-workforce";
import { lervoAgentIds, loadConvergenceDelegation } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { roleCatalog } from "./role-catalog.js";

/** How many agents one conversation may start with (Lervo ADE agents, "Participants"). */
const MAXIMUM_PARTICIPANTS = 8;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;

export interface WorkspaceParticipants {
  /** The participant whose session writes: the first one chosen. */
  readonly agentId: string;
  readonly participants: readonly string[];
}

/**
 * The participants a new conversation starts with: active team agents of the project, without
 * repeats, the first of them writing (ADR-0222's one writer per worktree generation). Lervo's own
 * agents never take part (ADR-0643). Absent participants start the conversation without an agent.
 */
export async function resolveParticipants(
  repositoryRoot: string,
  requested: unknown,
): Promise<WorkspaceParticipants | undefined> {
  if (requested === undefined) return undefined;
  if (
    !Array.isArray(requested) ||
    requested.length === 0 ||
    requested.length > MAXIMUM_PARTICIPANTS ||
    !requested.every((id) => typeof id === "string" && AGENT_ID.test(id)) ||
    new Set(requested).size !== requested.length
  )
    throw new CommandFailure(
      "participant_invalid",
      `participants is 1 to ${MAXIMUM_PARTICIPANTS} distinct agent IDs.`,
    );
  const team = await teamAgents(repositoryRoot);
  for (const id of requested as string[]) {
    const agent = team.find((candidate) => candidate.agentId === id);
    if (agent === undefined)
      throw new CommandFailure(
        "participant_invalid",
        `${id} is not an active agent of the project's team.`,
      );
    // An agent whose role does not resolve is shown, never launched (ADR-0674).
    if (agent.roleUnresolved === true)
      throw new CommandFailure(
        "agent_role_unresolved",
        `${agent.displayName}'s role does not resolve in this project, so no session starts for it.`,
        { agentId: id },
      );
  }
  return { agentId: requested[0] as string, participants: requested as string[] };
}

/** One active agent of the project's team, as a conversation names it. */
export interface TeamAgent {
  readonly agentId: string;
  readonly displayName: string;
  readonly roleName: string;
  /** Present when the agent's role does not resolve: it is shown, but no session starts for it. */
  readonly roleUnresolved?: true;
  /**
   * The owner's instructions for this agent alone, in the owner's words (pli_713c2e93), then the
   * defaults, its role's persona and the repository's, for each kind the owner gave none of, which
   * `byDefault` marks (pli_052e709f).
   */
  readonly instructions?: readonly {
    readonly kind: string;
    readonly text: string;
    readonly byDefault: boolean;
  }[];
  /**
   * The judgments its role holds its work to, inherited ones included (ADR-0808). They reach the
   * agent whether or not the owner gave it instructions, since they are the role's, not a default.
   */
  readonly roleJudgments?: readonly string[];
}

const withInstructions = (instructions: NonNullable<TeamAgent["instructions"]>) =>
  instructions.length === 0 ? {} : { instructions };
const withJudgments = (judgments: readonly string[] | undefined) =>
  judgments === undefined || judgments.length === 0 ? {} : { roleJudgments: judgments };

/**
 * The project's active team agents, in the order they were hired. Lervo's own agents are never
 * part of the team (ADR-0643): those that record their origin, and older records the core
 * recognizes as Lervo's.
 */
export async function teamAgents(repositoryRoot: string): Promise<TeamAgent[]> {
  const agents = await listAgents(repositoryRoot, { readOnly: true });
  const delegation =
    (await loadConvergenceDelegation(repositoryRoot).catch(() => null))?.delegation ?? null;
  const lervos = lervoAgentIds(agents, delegation);
  // A malformed role file names no role; the agent keeps its role ID.
  const defaults = await readAgentDefaults(repositoryRoot);
  const { names, roles, judgments } = await roleCatalog(repositoryRoot).catch(() => ({
    names: new Map<string, string>(),
    roles: [] as { roleId: string; name: string; description: string }[],
    judgments: new Map<string, string[]>(),
  }));
  return agents
    .filter(
      (agent) =>
        agent.status === "active" &&
        agent.origin !== "lervo" &&
        !(agent.origin === undefined && lervos.has(agent.agentId)),
    )
    .map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
      roleName: names.get(agent.roleId) ?? agent.roleId,
      ...(agent.roleResolution === undefined ? {} : { roleUnresolved: true as const }),
      ...withInstructions(
        effectiveAgentInstructions(agent.instructions, [
          ...defaults,
          ...rolePersona(roles.find((role) => role.roleId === agent.roleId) ?? {}),
        ]),
      ),
      ...withJudgments(judgments.get(agent.roleId)),
    }));
}
