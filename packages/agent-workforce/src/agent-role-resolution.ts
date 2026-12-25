// The `role_unresolved` state of an agent (ADR-0674). Every checkout of a repository shares one
// agent registry but resolves roles from its own files, so a checkout can read an agent whose role
// it cannot resolve. That agent is listed with the reason, so it never hides the rest of the team,
// and only an operation that needs its role contract fails.
import { RoleContractError } from "@lervo/roles";

import type { AgentRoleUnresolvedCode, WorkforceAgent } from "./types.js";
import { fail } from "./workforce-state-validation.js";

const UNRESOLVED_CODES: ReadonlySet<string> = new Set<AgentRoleUnresolvedCode>([
  "role_not_found",
  "role_profile_invalid",
  "evaluation_bundle_invalid",
  "role_contract_stale",
]);

/** The reason a role resolution failed, when it is one that marks the agent `role_unresolved`. */
export function unresolvedRoleCode(error: unknown): AgentRoleUnresolvedCode | null {
  return error instanceof RoleContractError && UNRESOLVED_CODES.has(error.code)
    ? (error.code as AgentRoleUnresolvedCode)
    : null;
}

/** The agent as the registry stores it: without the read-time `roleResolution`. */
export function storedAgent(agent: WorkforceAgent): WorkforceAgent {
  if (agent.roleResolution === undefined) return agent;
  const { roleResolution: _projection, ...stored } = agent;
  return stored;
}

/**
 * Fails with `agent_role_unresolved` when the agent's role does not resolve here, for an
 * operation that acts under the agent's role contract: claiming or running work, authorizing it,
 * widening a lease, or handing work over.
 */
export function assertAgentRoleResolved(agent: WorkforceAgent): void {
  if (agent.roleResolution === undefined) return;
  fail(
    "agent_role_unresolved",
    `Agent ${agent.agentId}'s role ${agent.roleId} does not resolve in this checkout (${agent.roleResolution.code}).`,
  );
}
