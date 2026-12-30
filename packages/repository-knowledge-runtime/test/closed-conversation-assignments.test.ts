import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  cancelAssignment,
  CONVERSATION_TASK_TYPE,
  createAssignment,
  createAssignmentCancellationPlan,
  listAssignments,
  WORKFORCE_LOCK_FILE,
} from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { expect, it } from "vitest";

import { readLeftAssignments } from "../src/left-assignments.js";
import { compactConvergenceWorkforce } from "../src/workforce-retention.js";
import { fixture } from "./fixture.js";

/** The assignment of a conversation that no generation names any more, finished. */
async function closedConversation(root: string): Promise<string> {
  const { assignmentId } = await createAssignment({
    repositoryRoot: root,
    taskType: CONVERSATION_TASK_TYPE,
    roleId: "developer",
    acceptanceCriteria: ["The conversation's change passes."],
    verificationSuiteIds: ["knowledge.fixture"],
    expectedPaths: [],
  });
  const request = { assignmentId, reason: "requested" as const, now: new Date() };
  const plan = createAssignmentCancellationPlan({
    assignments: await listAssignments(root),
    ...request,
  });
  await cancelAssignment({ ...request, repositoryRoot: root, expectedPlanId: plan.planId });
  return assignmentId;
}

it(
  "archives closed conversations' assignments each cycle, and names the ones a held lock left",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    try {
      const closed = [await closedConversation(f.root), await closedConversation(f.root)].sort();
      const home = await resolveRepositoryCoordinationHome(f.root, { readOnly: true });
      const lock = resolve(home.workforce, WORKFORCE_LOCK_FILE);
      await writeFile(lock, "", { mode: 0o600 });
      await compactConvergenceWorkforce(f.storage);
      expect(await readLeftAssignments(f.root)).toEqual({
        schemaVersion: 1,
        assignments: closed.map((assignmentId) => ({ assignmentId, code: "workforce_busy" })),
        total: 2,
      });
      expect(await listAssignments(f.root)).toHaveLength(2);
      await rm(lock);
      await compactConvergenceWorkforce(f.storage);
      expect(await listAssignments(f.root)).toEqual([]);
      expect(await readLeftAssignments(f.root)).toBeNull();
    } finally {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  },
);
