import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { resolveRoleContract } from "@lervo/roles";
import { afterEach, expect, it } from "vitest";

import {
  createConvergenceAssignment,
  listAssignments,
  registerAgent,
  type WorkforceEvent,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

it("gives each task of one stage its own assignment, and the same task the same one", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-workforce-convergence-"));
  roots.push(root);
  await mkdir(resolve(root, "docs"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_convergence_test_01" }));
  const contract = await resolveRoleContract(root, "developer");
  const agent = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    responsibilityPaths: ["docs"],
  });
  const events: WorkforceEvent[] = [];
  const create = (task: string, path: string) =>
    createConvergenceAssignment({
      repositoryRoot: root,
      taskType: `knowledge.convergence.assessment.${task.repeat(24)}`,
      roleId: "developer",
      expectedRoleVersion: contract.version,
      expectedRoleContractHash: contract.contractHash,
      requiredCapabilityHash: agent.capabilityHash,
      // The stage, its input, and the agent are the same for every task here.
      convergence: {
        contractVersion: 1,
        obligationId: `kconv_${"a".repeat(24)}`,
        baselineEventId: "evt_convergence_baseline_001",
        baselineEventHash: `sha256:${"b".repeat(64)}`,
        stage: "assessment",
        inputArtifactHash: `sha256:${"c".repeat(64)}`,
        delegationHash: `sha256:${"d".repeat(64)}`,
        agentId: agent.agentId,
      },
      accessMode: "read_only",
      acceptanceCriteria: ["Converge the assessment."],
      verificationSuiteIds: ["knowledge.lifecycle"],
      expectedPaths: [path],
      recordEvent: (event: WorkforceEvent) => void events.push(event),
    });
  // Classifying document routes, then assessing other documents.
  const routes = await create("1", "docs/routes.md");
  const assessment = await create("2", "docs/assessed.md");
  expect(assessment.assignmentId).not.toBe(routes.assignmentId);
  // The same task is still one assignment, and the same ID never stands for other paths.
  expect((await create("1", "docs/routes.md")).assignmentId).toBe(routes.assignmentId);
  await expect(create("1", "docs/other.md")).rejects.toMatchObject({ code: "assignment_invalid" });
  expect(await listAssignments(root)).toHaveLength(2);
  expect(events).toHaveLength(2);
});
