import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentModel,
  changeAgentModel,
  listAgents,
  registerAgent,
  roleModel,
} from "../src/index.js";
import { readAgentRegistryState } from "../src/agent-registry.js";
import { validAgentModel } from "../src/workforce-state-validation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-model-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_agent_model",
      now: new Date("2026-11-27T00:00:00.000Z"),
    }),
  );
  return root;
}

describe("an agent's model and effort (ADR-0647)", () => {
  it("chooses a team agent's model by its role and leaves Lervo's own to its routes", async () => {
    const root = await project();
    const developer = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const writer = await registerAgent({ repositoryRoot: root, roleId: "writer", origin: "team" });
    const worker = await registerAgent({
      repositoryRoot: root,
      roleId: "researcher",
      origin: "lervo",
    });
    // The role chooses the model and the provider the effort (ADR-0723), derived and not stored,
    // so an older Lervo still reads the record.
    expect(developer.model).toBeUndefined();
    expect(agentModel(developer)).toEqual({ tier: "strong", effort: "auto", source: "role" });
    expect(agentModel(writer)).toEqual({ tier: "balanced", effort: "auto", source: "role" });
    expect(worker.model).toBeUndefined();
    // A role the table does not name, and a record from before the field, get a strong model.
    expect(roleModel("data-steward")).toEqual({ tier: "strong", effort: "auto", source: "role" });
    expect(agentModel({ roleId: "writer" })).toEqual(agentModel(writer));
    // An effort a role chose before ADR-0723 reads as auto; only the owner's choice stands.
    expect(
      agentModel({
        roleId: "developer",
        model: { tier: "strong", effort: "xhigh", source: "role" },
      }),
    ).toEqual({ tier: "strong", effort: "auto", source: "role" });
    expect(
      agentModel({
        roleId: "developer",
        model: { tier: "strong", effort: "max", source: "owner" },
      }),
    ).toEqual({ tier: "strong", effort: "max", source: "owner" });
  });

  it("records the owner's choice once, and refuses Lervo's own agents and stale revisions", async () => {
    const root = await project();
    const owner = await registerAgent({ repositoryRoot: root, roleId: "researcher" });
    const changed = await changeAgentModel({
      repositoryRoot: root,
      agentId: owner.agentId,
      expectedRevision: owner.revision,
      tier: "frontier",
      effort: "max",
    });
    expect(changed).toMatchObject({
      model: { tier: "frontier", effort: "max", source: "owner" },
      revision: owner.revision + 1,
    });
    expect(
      (await listAgents(root)).find((agent) => agent.agentId === owner.agentId)?.model,
    ).toEqual(changed.model);
    await expect(
      changeAgentModel({
        repositoryRoot: root,
        agentId: owner.agentId,
        expectedRevision: owner.revision,
        tier: "fast",
        effort: "low",
      }),
    ).rejects.toMatchObject({ code: "agent_state_conflict" });
    const worker = await registerAgent({
      repositoryRoot: root,
      roleId: "researcher",
      origin: "lervo",
    });
    await expect(
      changeAgentModel({
        repositoryRoot: root,
        agentId: worker.agentId,
        expectedRevision: worker.revision,
        tier: "fast",
        effort: "low",
      }),
    ).rejects.toMatchObject({ code: "agent_state_conflict" });
  });

  it("reads a stored auto, and stores the owner's auto only as an older Lervo reads it", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "writer" });
    // A record that already holds auto, as a later release writes it, reads as valid.
    expect(validAgentModel({ tier: "frontier", effort: "auto", source: "owner" })).toBe(true);
    const named = await changeAgentModel({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      tier: "balanced",
      effort: "max",
    });
    expect(named.model).toEqual({ tier: "balanced", effort: "max", source: "owner" });
    // Auto at the role's tier stores no model, which every reader accepts.
    const auto = await changeAgentModel({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: named.revision,
      tier: "balanced",
      effort: "auto",
    });
    expect(auto.model).toBeUndefined();
    expect(agentModel(auto)).toEqual({ tier: "balanced", effort: "auto", source: "role" });
    // Auto at another tier waits for a later release, and the record stays as it was.
    await expect(
      changeAgentModel({
        repositoryRoot: root,
        agentId: agent.agentId,
        expectedRevision: auto.revision,
        tier: "frontier",
        effort: "auto",
      }),
    ).rejects.toMatchObject({ code: "agent_invalid" });
    const stored = (await listAgents(root)).find(
      (candidate) => candidate.agentId === agent.agentId,
    );
    expect(stored).toMatchObject({ revision: auto.revision });
    expect(stored?.model).toBeUndefined();
    // An older Lervo, whose readers accept only the named efforts, still reads every agent.
    await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const { value } = await readAgentRegistryState(root, { readOnly: true });
    const olderEfforts = ["low", "medium", "high", "xhigh", "max"];
    for (const recorded of value.agents)
      if (recorded.model !== undefined) expect(olderEfforts).toContain(recorded.model.effort);
    expect(value.agents.filter((recorded) => recorded.model === undefined)).toHaveLength(2);
  });
});
