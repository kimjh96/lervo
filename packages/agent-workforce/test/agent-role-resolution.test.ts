import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import {
  changeAgentStatus,
  claimAssignment,
  createAssignment,
  listAgents,
  readAgentRoleId,
  registerAgent,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-role-resolution-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_agent_role_resolution_01" }));
  return root;
}

const roleSource = `${JSON.stringify({
  schemaVersion: 1,
  kind: "lervo_repository_role",
  roleId: "learning-engineer",
  version: "1.0.0",
  extends: [{ roleId: "developer", version: "1.0.0" }],
  profile: { name: "Learning Engineer", description: "Builds the learning pipeline." },
  checks: [],
})}\n`;

describe("an agent whose role does not resolve (ADR-0674)", () => {
  it("is listed as role-unresolved beside the rest of the team, and only its contract work fails", async () => {
    const root = await repository();
    const rolePath = resolve(root, ".lervo/roles/learning-engineer.json");
    await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
    await writeFile(rolePath, roleSource);
    const teammate = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const unresolved = await registerAgent({ repositoryRoot: root, roleId: "learning-engineer" });
    const work = await createAssignment({
      repositoryRoot: root,
      taskType: "review",
      roleId: "developer",
      acceptanceCriteria: ["Review the change."],
      verificationSuiteIds: ["project.quick"],
      expectedPaths: ["src/change.ts"],
    });
    // As in the axli incident: the role source is missing from the checkout that reads the team.
    await rm(rolePath);

    const agents = await listAgents(root);
    expect(agents).toHaveLength(2);
    expect(agents.find((agent) => agent.agentId === teammate.agentId)).not.toHaveProperty(
      "roleResolution",
    );
    expect(agents.find((agent) => agent.agentId === unresolved.agentId)).toMatchObject({
      roleId: "learning-engineer",
      roleContractHash: unresolved.roleContractHash,
      roleResolution: { status: "unresolved", code: "role_not_found" },
    });

    // Work that needs the unresolved agent's contract fails with a stable code.
    await expect(
      claimAssignment({
        repositoryRoot: root,
        assignmentId: work.assignmentId,
        agentId: unresolved.agentId,
        sessionId: "ses_unresolved_role_claim_01",
      }),
    ).rejects.toMatchObject({ code: "agent_role_unresolved" });
    // The rest of the team works as before.
    await expect(
      claimAssignment({
        repositoryRoot: root,
        assignmentId: work.assignmentId,
        agentId: teammate.agentId,
        sessionId: "ses_resolved_role_claim_01",
      }),
    ).resolves.toMatchObject({ status: "leased", assigneeAgentId: teammate.agentId });

    // A change that needs no contract, such as pausing the agent, goes on, and the mark is never
    // stored.
    await changeAgentStatus({
      repositoryRoot: root,
      agentId: unresolved.agentId,
      expectedRevision: unresolved.revision,
      status: "suspended",
    });
    const home = await resolveRepositoryCoordinationHome(root);
    const stored = await readFile(resolve(home.workforce, "agents.json"), "utf8");
    expect(stored).not.toContain("roleResolution");

    // Once the role resolves again, so does the agent.
    await writeFile(rolePath, roleSource);
    expect(
      (await listAgents(root)).find((agent) => agent.agentId === unresolved.agentId),
    ).not.toHaveProperty("roleResolution");
  });
});

// pli_a15e2274: a role source naming a check category this release does not know failed the
// evaluation bundle, and the whole team listing failed with it (ADR-0848).
it("lists the team when one role source fails its evaluation bundle, with only that agent unresolved", async () => {
  const root = await repository();
  await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
  await writeFile(resolve(root, ".lervo/roles/learning-engineer.json"), roleSource);
  const reviewerPath = resolve(root, ".lervo/roles/release-reviewer.json");
  const reviewerSource = (checks: unknown[]) =>
    `${JSON.stringify({
      schemaVersion: 1,
      kind: "lervo_repository_role",
      roleId: "release-reviewer",
      version: "1.0.0",
      extends: [{ roleId: "researcher", version: "1.0.0" }],
      profile: { name: "Release Reviewer", description: "Reviews the release." },
      checks,
    })}\n`;
  await writeFile(reviewerPath, reviewerSource([]));
  const teammate = await registerAgent({ repositoryRoot: root, roleId: "developer" });
  const learning = await registerAgent({ repositoryRoot: root, roleId: "learning-engineer" });
  const reviewer = await registerAgent({ repositoryRoot: root, roleId: "release-reviewer" });
  await writeFile(
    reviewerPath,
    reviewerSource([
      {
        checkId: "release.unknown",
        category: "a_category_this_release_does_not_know",
        method: "deterministic",
        requirement: "The release names a category a later release reads.",
        verificationSuiteId: null,
        evidenceRequired: true,
      },
    ]),
  );

  const agents = await listAgents(root);
  expect(agents.map((agent) => agent.agentId).sort()).toEqual(
    [teammate.agentId, learning.agentId, reviewer.agentId].sort(),
  );
  for (const agentId of [teammate.agentId, learning.agentId])
    expect(agents.find((agent) => agent.agentId === agentId)).not.toHaveProperty(
      "roleResolution",
    );
  expect(agents.find((agent) => agent.agentId === reviewer.agentId)).toMatchObject({
    roleResolution: { status: "unresolved", code: "evaluation_bundle_invalid" },
  });
});

// A hook needs only the agent's role ID to deliver its role's lessons (ADR-0693 decision 8). It
// used to verify the whole team's role contracts for it on every session start (pli_95283bb6).
it("reads an agent's stored role ID as the verified list gives it, without verifying the team", async () => {
  const root = await repository();
  const rolePath = resolve(root, ".lervo/roles/learning-engineer.json");
  await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
  await writeFile(rolePath, roleSource);
  const resolved = await registerAgent({ repositoryRoot: root, roleId: "developer" });
  const unresolved = await registerAgent({ repositoryRoot: root, roleId: "learning-engineer" });
  await rm(rolePath);
  const listed = await listAgents(root, { readOnly: true });
  for (const agent of [resolved, unresolved])
    await expect(readAgentRoleId(root, agent.agentId, { readOnly: true })).resolves.toBe(
      listed.find((item) => item.agentId === agent.agentId)!.roleId,
    );
  await expect(readAgentRoleId(root, unresolved.agentId)).resolves.toBe("learning-engineer");
  await expect(readAgentRoleId(root, `agt_${"0".repeat(24)}`)).resolves.toBeNull();
});
