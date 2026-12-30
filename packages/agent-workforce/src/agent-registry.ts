import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";
import { type AgentRoleUnresolvedCode, type WorkforceAgent } from "./types.js";
import {
  assertRoleContractBinding,
  createRoleContractResolver,
  roleProfileHash,
  type RoleContractResolver,
} from "@lervo/roles";
import { digest, stableJson, fail, validAgent } from "./workforce-state-validation.js";
import {
  CapabilityPackageError,
  discoverCapabilityInventory,
  resolveCapabilities,
  type DiscoveredCapability,
} from "@lervo/capabilities";
import { withAgentDisplayIdentity } from "./agent-display-identity.js";
import { storedAgent, unresolvedRoleCode } from "./agent-role-resolution.js";
import { state, readBounded } from "./workforce-state-io.js";
import { resolve } from "node:path";
import { workforceLimits } from "./limits.js";

export interface AgentRegistry {
  schemaVersion: 1;
  kind: "lervo_agent_registry";
  agents: WorkforceAgent[];
}

export async function readAgentRegistryState(
  root: string,
  options: { readOnly?: boolean } = {},
): Promise<{
  path: string;
  lockPath: string;
  source: string | null;
  value: AgentRegistry;
  projectId: string;
}> {
  const current = await state(root, options);
  const path = resolve(current.base, "agents.json");
  const source = await readBounded(path);
  const value =
    source === null
      ? { schemaVersion: 1 as const, kind: "lervo_agent_registry" as const, agents: [] }
      : (JSON.parse(source) as AgentRegistry);
  if (
    value.schemaVersion !== 1 ||
    value.kind !== "lervo_agent_registry" ||
    !Array.isArray(value.agents) ||
    value.agents.length > workforceLimits.maximumAgents + workforceLimits.maximumLervoAgents ||
    !value.agents.every((agent) => validAgent(agent, current.manifest.projectId)) ||
    // Counted only once every entry is a valid agent, so a malformed one fails as invalid.
    value.agents.filter((agent) => agent.origin !== "lervo").length > workforceLimits.maximumAgents
  )
    fail("workforce_state_invalid", "The agent registry is invalid.");
  const ids = value.agents.map((agent) => agent.agentId);
  if (
    new Set(ids).size !== ids.length ||
    value.agents.some((agent) => agent.parentAgentId !== null && !ids.includes(agent.parentAgentId))
  )
    fail(
      "workforce_state_invalid",
      "The agent registry contains duplicate or missing parent identities.",
    );
  return {
    path,
    lockPath: resolve(current.base, "agents.lock"),
    source,
    value,
    projectId: current.manifest.projectId,
  };
}

/**
 * The role and capability sources one registry read checks every agent against. Each is read at
 * most once per registry read, so one read costs the same however many agents it holds.
 */
interface RegistryReadSources {
  resolveRole: RoleContractResolver;
  loadInventory(): Promise<readonly DiscoveredCapability[]>;
}

function registryReadSources(root: string): RegistryReadSources {
  let inventory: Promise<readonly DiscoveredCapability[]> | undefined;
  return {
    resolveRole: createRoleContractResolver(root),
    loadInventory: () => (inventory ??= discoverCapabilityInventory({ repositoryRoot: root })),
  };
}

/** The agent as stored, marked `role_unresolved` with `code` (ADR-0674). */
function unresolved(agent: WorkforceAgent, code: AgentRoleUnresolvedCode): WorkforceAgent {
  return { ...agent, roleResolution: { status: "unresolved", code } };
}

/**
 * The agent with its role and capability binding verified against the checkout's role contract.
 * An agent whose role does not resolve here, whose binding names another version of the role than
 * the checkout holds, or whose capability binding drifted is returned as stored, marked
 * `role_unresolved` (ADR-0674), so one such agent never hides the team. A legacy record the
 * current built-in contract cannot bind still fails: it is invalid state the upgrade repairs.
 */
async function normalizeAgentRole(
  root: string,
  agent: WorkforceAgent,
  sources: RegistryReadSources,
): Promise<WorkforceAgent> {
  // Retirement is terminal; removed role sources must not erase inspectable historical identities.
  if (
    agent.status === "retired" &&
    agent.roleVersion !== undefined &&
    agent.roleContractHash !== undefined
  )
    return agent;
  let contract;
  try {
    contract = await sources.resolveRole(agent.roleId);
  } catch (error) {
    const code = unresolvedRoleCode(error);
    if (code === null) throw error;
    return unresolved(agent, code);
  }
  const currentProfileHash = roleProfileHash(contract.definition.profile);
  const legacyCapabilityHash = digest(stableJson(contract.definition.profile.capabilities));
  if (agent.roleVersion === undefined || agent.roleContractHash === undefined) {
    if (
      contract.sourceKind !== "built_in" ||
      agent.roleProfileHash !== currentProfileHash ||
      agent.capabilityHash !== legacyCapabilityHash ||
      agent.capabilityPackages !== undefined
    ) {
      fail(
        "workforce_state_invalid",
        `Legacy agent ${agent.agentId} cannot be bound to the current built-in role contract.`,
      );
    }
    return { ...agent, roleVersion: contract.version, roleContractHash: contract.contractHash };
  }
  try {
    assertRoleContractBinding(contract, agent);
  } catch (error) {
    if (unresolvedRoleCode(error) !== "role_contract_stale") throw error;
    // Another checkout holds another version of the role, as a sibling worktree on an older commit.
    return unresolved(agent, "role_contract_stale");
  }
  if (agent.capabilityPackages === undefined)
    return agent.capabilityHash === legacyCapabilityHash
      ? agent
      : unresolved(agent, "capability_binding_stale");
  let current;
  try {
    current = await resolveCapabilities({
      repositoryRoot: root,
      // Most agents name no package, and the installed ones, old versions included, only add up.
      inventory: agent.capabilityPackages.length === 0 ? [] : await sources.loadInventory(),
      projectId: agent.projectId,
      capabilityIds: agent.capabilityPackages.map((item) => item.capabilityId),
      provider: agent.provider,
      platform: process.platform,
      generatedAt: agent.updatedAt,
      allowedPermissions: Object.entries(contract.definition.profile.capabilities)
        .filter(([, decision]) => decision === "allow")
        .map(([permission]) => permission),
    });
  } catch (error) {
    // A package the binding names is gone, changed, or unreadable here.
    if (!(error instanceof CapabilityPackageError)) throw error;
    return unresolved(agent, "capability_binding_stale");
  }
  const packages = current.selected.map(
    ({ capabilityId, kind, version, contentHash, sourceKind }) => ({
      capabilityId,
      kind,
      version,
      contentHash,
      sourceKind,
    }),
  );
  if (stableJson(packages) !== stableJson(agent.capabilityPackages))
    return unresolved(agent, "capability_binding_stale");
  const currentCapabilityHash = digest(
    stableJson({
      permissions: contract.definition.profile.capabilities,
      packages: packages.map(({ capabilityId, version, contentHash }) => ({
        capabilityId,
        version,
        contentHash,
      })),
    }),
  );
  return agent.capabilityHash === currentCapabilityHash
    ? agent
    : unresolved(agent, "capability_binding_stale");
}

/** Every agent of the registry, verified, with `role_unresolved` marks where a role is missing. */
async function readVerifiedAgents(root: string, options: { readOnly?: boolean }) {
  const current = await readAgentRegistryState(root, options);
  const sources = registryReadSources(root);
  // A stored mark is never trusted: each read decides it again.
  const agents = await Promise.all(
    current.value.agents.map((agent) =>
      normalizeAgentRole(root, withAgentDisplayIdentity(storedAgent(agent)), sources),
    ),
  );
  return { current, agents };
}

/**
 * The registry for a change: every agent verified, as the registry stores it. An agent whose role
 * does not resolve keeps its stored binding, so a change to another agent, or one that needs no
 * contract such as retiring it, writes it back unchanged.
 */
export async function registry(
  root: string,
  options: { readOnly?: boolean } = {},
): Promise<{
  path: string;
  lockPath: string;
  source: string | null;
  value: AgentRegistry;
  projectId: string;
}> {
  const { current, agents } = await readVerifiedAgents(root, options);
  return {
    path: current.path,
    lockPath: current.lockPath,
    source: current.source,
    value: { ...current.value, agents: agents.map(storedAgent) },
    projectId: current.projectId,
  };
}

/**
 * The project's agents, each verified against its role contract. An agent whose role does not
 * resolve in this checkout is listed with `roleResolution` rather than failing the list, so one
 * unresolved role never hides the rest of the team (ADR-0674). With `readOnly` it creates nothing:
 * a repository without a coordination home has no agents, as it has no assignments, where the
 * read-only home lookup alone would refuse it and fail a reader such as the memory rise.
 */
export async function listAgents(
  root: string,
  options: { readOnly?: boolean } = {},
): Promise<WorkforceAgent[]> {
  if (options.readOnly === true && (await inspectRepositoryCoordinationHome(root)) === null)
    return [];
  return structuredClone((await readVerifiedAgents(root, options)).agents);
}

/**
 * One agent's stored role, or null when the registry has no such agent. Neither verifying the role
 * nor normalizing the agent changes it, so a reader that needs only the role, such as the hook
 * that picks a session's memory, does not verify the whole team on every call (pli_95283bb6).
 */
export async function readAgentRoleId(
  root: string,
  agentId: string,
  options: { readOnly?: boolean } = {},
): Promise<string | null> {
  const { value } = await readAgentRegistryState(root, options);
  return value.agents.find((agent) => agent.agentId === agentId)?.roleId ?? null;
}
