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
  rolePersona,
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

/**
 * The defaults an agent follows until the owner gives their own (pli_052e709f): its role's persona
 * and the repository's default instructions, for the kinds the owner gave none of.
 */
export async function agentRoleDefaults(
  root: string,
  agent: Pick<WorkforceAgent, "roleId" | "instructions">,
): Promise<EffectiveAgentInstruction[]> {
  const { roles } = await roleCatalog(root).catch(() => ({ roles: [] }));
  return effectiveAgentInstructions(agent.instructions, [
    ...(await readAgentDefaults(root)),
    ...rolePersona(roles.find((role) => role.roleId === agent.roleId) ?? {}),
  ]).filter((item) => item.byDefault);
}

/**
 * The instructions in force for `agentId`, the owner's first. None for an agent the registry does
 * not hold, and none for Lervo's own agents, which no owner instructs. It verifies no role and
 * creates nothing; a registry that cannot be read rejects, so a caller never takes an unread
 * instruction for none. Roles that cannot be read give no persona, as in what the agent is given.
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
  return [
    ...(agent.instructions ?? []).map(({ instructionId, kind, text }) => ({
      agentId,
      displayName,
      instructionId,
      kind,
      text,
    })),
    ...(await agentRoleDefaults(root, agent)).map(({ kind, text }) => ({
      agentId,
      displayName,
      instructionId: null,
      kind,
      text,
    })),
  ];
}
