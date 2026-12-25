// The instructions one agent follows now (pli_713c2e93, pli_052e709f): the owner's own for it, and
// for each kind the owner gave none of, the repository's and its role's defaults. The turn judgment
// reads them beside the owner rules (ADR-0852, section 3), so this is the one place that puts them
// together for a single agent.
import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";
import { roleCatalog } from "@lervo/roles";

import { withAgentDisplayIdentity } from "./agent-display-identity.js";
import { readAgentRegistryState } from "./agent-registry.js";
import {
  effectiveAgentInstructions,
  readAgentDefaults,
  requireAgentDefaults,
  rolePersona,
  type DefaultInstructionText,
  type EffectiveAgentInstruction,
} from "./role-default-instructions.js";
import type { AgentInstructionKind, WorkforceAgent } from "./types.js";

/** One instruction in force for one agent. */
export interface AgentInstructionInForce {
  agentId: string;
  displayName: string;
  /** The owner's instruction, or null for a default, which the registry does not store. */
  instructionId: string | null;
  kind: AgentInstructionKind;
  text: string;
}

type InstructedAgent = Pick<WorkforceAgent, "roleId" | "instructions">;

/** The defaults of `repository` and `persona` that the owner's instructions leave in force. */
const defaultsInForce = (
  agent: InstructedAgent,
  repository: readonly DefaultInstructionText[],
  persona: readonly DefaultInstructionText[],
): EffectiveAgentInstruction[] =>
  effectiveAgentInstructions(agent.instructions, [...repository, ...persona]).filter(
    (item) => item.byDefault,
  );

/** The persona of the agent's role; rejects when its role is there and does not resolve. */
async function requireRolePersona(
  root: string,
  agent: InstructedAgent,
): Promise<DefaultInstructionText[]> {
  const { roles, failures } = await roleCatalog(root);
  const failure = failures.get(agent.roleId);
  if (failure !== undefined) throw failure;
  return rolePersona(roles.find((role) => role.roleId === agent.roleId) ?? {});
}

/**
 * The defaults an agent follows until the owner gives their own (pli_052e709f): its role's persona
 * and the repository's default instructions, for the kinds the owner gave none of. For what an
 * agent is shown: a source that cannot be read gives none.
 */
export async function agentRoleDefaults(
  root: string,
  agent: InstructedAgent,
): Promise<EffectiveAgentInstruction[]> {
  return defaultsInForce(
    agent,
    await readAgentDefaults(root),
    await requireRolePersona(root, agent).catch(() => []),
  );
}

/**
 * The instructions in force for `agentId`, the owner's first. None for an agent the registry does
 * not hold, and none for Lervo's own agents, which no owner instructs. It verifies no role and
 * creates nothing. It rejects when any source of them cannot be read, the registry, the default
 * instructions, or the agent's own role, so a caller never takes an unread instruction for none.
 * Another role's broken file is no source of this agent's, and rejects nothing (ADR-0848).
 */
export async function readAgentInstructionsInForce(
  root: string,
  agentId: string,
): Promise<AgentInstructionInForce[]> {
  if ((await inspectRepositoryCoordinationHome(root)) === null) return [];
  const { value } = await readAgentRegistryState(root, { readOnly: true });
  const agent = value.agents.find((item) => item.agentId === agentId);
  if (agent === undefined || agent.origin === "lervo") return [];
  const { displayName } = withAgentDisplayIdentity(agent);
  const [repository, persona] = await Promise.all([
    requireAgentDefaults(root),
    requireRolePersona(root, agent),
  ]);
  return [
    ...(agent.instructions ?? []).map(({ instructionId, kind, text }) => ({
      agentId,
      displayName,
      instructionId,
      kind,
      text,
    })),
    ...defaultsInForce(agent, repository, persona).map(({ kind, text }) => ({
      agentId,
      displayName,
      instructionId: null,
      kind,
      text,
    })),
  ];
}
