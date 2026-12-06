// Each team agent's model and effort (ADR-0647): its role chooses the model when it is hired, the
// provider chooses the effort (ADR-0723), and the owner may change both.
import { registry } from "./agent-registry.js";
import {
  type AgentModel,
  type ModelEffort,
  type ModelTier,
  type WorkforceAgent,
  type WorkforceEventRecorder,
  modelEfforts,
  modelTiers,
} from "./types.js";
import { AGENT_ID, fail } from "./workforce-state-validation.js";
import { transition } from "./workforce-state-io.js";

/**
 * What each built-in role's work asks of a model. Deciding and researching weigh judgment over
 * speed; writing and ideas do well on a balanced model. A role the table does not name, such as a
 * repository's own, gets a strong model.
 */
const ROLE_TIERS: Readonly<Record<string, ModelTier>> = {
  "product-owner": "strong",
  ceo: "strong",
  developer: "strong",
  researcher: "strong",
  designer: "strong",
  ideation: "balanced",
  writer: "balanced",
  marketer: "balanced",
};

/**
 * The model and effort a role's agents start with: the role's tier, and `auto`, so the provider
 * picks the effort. Lervo never chooses an effort by role (ADR-0723).
 */
export function roleModel(roleId: string): AgentModel {
  return { tier: ROLE_TIERS[roleId] ?? "strong", effort: "auto", source: "role" };
}

/**
 * The model and effort an agent's sessions run with: the owner's choice, or its role's. A model
 * recorded with `source: role` is only what its role chose when it was recorded, so it reads as the
 * role's model now: the current role's tier, after a role change too, at `auto` (ADR-0723).
 */
export function agentModel(agent: Pick<WorkforceAgent, "roleId" | "model">): AgentModel {
  return agent.model?.source === "owner" ? agent.model : roleModel(agent.roleId);
}

function withoutModel(agent: WorkforceAgent): WorkforceAgent {
  const { model: _model, ...rest } = agent;
  return rest;
}

/**
 * ADR-0723: an agent at effort `auto` stores no model, as a new hire does, so a record older Lervo
 * reads stays valid: its readers accept only named efforts. That is the role's tier, so `auto` at
 * another tier waits until every reader accepts a stored `auto`.
 */
function autoAtRoleTier(roleId: string, tier: ModelTier): Record<string, never> {
  if (tier !== roleModel(roleId).tier)
    fail(
      "agent_invalid",
      `Auto effort runs on the role's own tier (${roleModel(roleId).tier}) until a later release stores it with any tier; choose that tier or a named effort.`,
    );
  return {};
}

/**
 * Sets a team agent's model and effort as the owner chose them. The change applies from the
 * agent's next session; a running session keeps the model it started with.
 */
export async function changeAgentModel(input: {
  repositoryRoot: string;
  agentId: string;
  expectedRevision: number;
  tier: ModelTier;
  effort: ModelEffort;
  actorAgentId?: string;
  now?: Date;
  recordEvent?: WorkforceEventRecorder;
}): Promise<WorkforceAgent> {
  if (
    !AGENT_ID.test(input.agentId) ||
    !modelTiers.includes(input.tier) ||
    !modelEfforts.includes(input.effort)
  )
    fail("agent_invalid", "The agent model transition is invalid.");
  const now = input.now ?? new Date();
  const current = await registry(input.repositoryRoot);
  const index = current.value.agents.findIndex((agent) => agent.agentId === input.agentId);
  if (index < 0) fail("agent_not_found", "The agent does not exist.");
  const existing = current.value.agents[index]!;
  const previous = agentModel(existing);
  if (
    existing.revision !== input.expectedRevision ||
    existing.status === "retired" ||
    existing.origin === "lervo"
  )
    fail("agent_state_conflict", "The agent revision, lifecycle, or origin conflicts.");
  const agent: WorkforceAgent = {
    ...withoutModel(existing),
    ...(input.effort === "auto"
      ? autoAtRoleTier(existing.roleId, input.tier)
      : { model: { tier: input.tier, effort: input.effort, source: "owner" } }),
    revision: existing.revision + 1,
    updatedAt: now.toISOString(),
  };
  const agents = current.value.agents.map((candidate, candidateIndex) =>
    candidateIndex === index ? agent : candidate,
  );
  return transition({
    path: current.path,
    lockPath: current.lockPath,
    now,
    content: `${JSON.stringify({ ...current.value, agents }, null, 2)}\n`,
    result: structuredClone(agent),
    ...(input.recordEvent === undefined ? {} : { recordEvent: input.recordEvent }),
    expectedBefore: current.source,
    event: {
      type: "agent.identity.changed",
      occurredAt: agent.updatedAt,
      actorAgentId: input.actorAgentId ?? null,
      payload: {
        changeKind: "model",
        agentId: agent.agentId,
        previousModelTier: previous.tier,
        previousEffort: previous.effort,
        modelTier: input.tier,
        effort: input.effort,
        revision: agent.revision,
      },
    },
  });
}
