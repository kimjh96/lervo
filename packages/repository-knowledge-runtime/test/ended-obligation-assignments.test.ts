import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  cancelAssignment,
  claimAssignment,
  CONVERSATION_TASK_TYPE,
  createAssignment,
  createAssignmentCancellationPlan,
  createConvergenceAssignment,
  listAssignments,
  WORKFORCE_LOCK_FILE,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { sha256, stableId } from "@lervo/repository-knowledge";
import { resolveRoleContract } from "@lervo/roles";
import { readLeftAssignments } from "../src/left-assignments.js";
import { recordConvergenceWorkforceEvent } from "../src/workforce-event.js";
import { compactConvergenceWorkforce } from "../src/workforce-retention.js";
import { fixture } from "./fixture.js";

/**
 * `beside`: assignments the listing holds beside the stored ones, so a test can pass the archival
 * bound. `failure`: what a cancellation fails with, in place of being made.
 */
const workforce = vi.hoisted(() => ({
  beside: [] as unknown[],
  failure: null as Error | null,
}));
vi.mock("@lervo/agent-workforce", async (original) => {
  const actual = await original<typeof import("@lervo/agent-workforce")>();
  return {
    ...actual,
    listAssignments: async (...input: Parameters<typeof actual.listAssignments>) => [
      ...(await actual.listAssignments(...input)),
      ...(workforce.beside as WorkforceAssignment[]),
    ],
    cancelAssignment: async (...input: Parameters<typeof actual.cancelAssignment>) => {
      if (workforce.failure !== null) throw workforce.failure;
      return actual.cancelAssignment(...input);
    },
  };
});

const ENDED = `kconv_${"a".repeat(24)}`;
const OPEN = `kconv_${"b".repeat(24)}`;

/** Records `ENDED` as ended, and creates stage assignments as the convergence worker does. */
async function endedObligation() {
  const f = await fixture(true);
  const { delegation, storage } = f;
  const agentId = delegation!.parentAgentId;
  const role = await resolveRoleContract(f.root, "developer");
  const recordEvent = (event: Parameters<typeof recordConvergenceWorkforceEvent>[1]) =>
    recordConvergenceWorkforceEvent(storage, event);
  const stage = (obligationId: string, name: "assessment" | "normalization_apply", input: string) =>
    createConvergenceAssignment({
      repositoryRoot: f.root,
      taskType: `knowledge.convergence.${name}`,
      roleId: "developer",
      expectedRoleVersion: role.version,
      expectedRoleContractHash: role.contractHash,
      requiredCapabilityHash: delegation!.roles.writer.capabilityHash,
      convergence: {
        contractVersion: 1,
        obligationId,
        baselineEventId: stableId("evt", [obligationId], 32),
        baselineEventHash: sha256(obligationId),
        stage: name,
        inputArtifactHash: sha256(input),
        delegationHash: sha256("delegation"),
        agentId,
      },
      accessMode: "write",
      acceptanceCriteria: ["Keep the exact stage."],
      verificationSuiteIds: ["knowledge.fixture"],
      expectedPaths: [`docs/specs/${name}-${input}.md`],
      recordEvent,
    });
  const terminalId = stableId("evt", [ENDED, "terminal"], 32);
  const get = f.events.get.bind(f.events);
  vi.spyOn(f.events, "get").mockImplementation((eventId) =>
    eventId === terminalId
      ? ({
          eventId: terminalId,
          eventHash: sha256("terminal"),
          projectId: storage.manifest.projectId,
          type: "repository.knowledge.convergence.recorded",
          payload: { obligationId: ENDED },
        } as unknown as ReturnType<typeof get>)
      : get(eventId),
  );
  return {
    ...f,
    stage,
    lease: (assignmentId: string) =>
      claimAssignment({
        repositoryRoot: f.root,
        assignmentId,
        agentId,
        sessionId: `ses_${"c".repeat(32)}`,
        recordEvent,
      }),
    /**
     * Holds the workforce lock as a process killed before it wrote its name leaves it.
     */
    lockWorkforce: async () => {
      const home = await resolveRepositoryCoordinationHome(f.root, { readOnly: true });
      const path = resolve(home.workforce, WORKFORCE_LOCK_FILE);
      await writeFile(path, "", { mode: 0o600 });
      return () => rm(path);
    },
    /** Ends a stage the way a finished turn leaves it. */
    end: async (assignmentId: string) => {
      const request = { assignmentId, reason: "requested" as const, now: new Date() };
      const plan = createAssignmentCancellationPlan({
        assignments: await listAssignments(f.root),
        ...request,
      });
      await cancelAssignment({
        ...request,
        repositoryRoot: f.root,
        expectedPlanId: plan.planId,
        recordEvent,
      });
    },
    cancelled: () =>
      f.events.list({ types: ["assignment.cancelled"] }).map((event) => event.payload),
    cleanup: async () => {
      vi.restoreAllMocks();
      workforce.beside = [];
      workforce.failure = null;
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

it("cancels an unfinished stage of an ended obligation and leaves open and leased ones", async () => {
  const f = await endedObligation();
  try {
    const left = await f.stage(ENDED, "normalization_apply", "left");
    const leased = await f.stage(ENDED, "assessment", "leased");
    const open = await f.stage(OPEN, "normalization_apply", "open");
    await f.lease(leased.assignmentId);

    await compactConvergenceWorkforce(f.storage);
    // A second cycle finds nothing left to cancel.
    await compactConvergenceWorkforce(f.storage);

    const status = new Map(
      (await listAssignments(f.root)).map((item) => [item.assignmentId, item.status]),
    );
    expect(status.get(left.assignmentId)).toBe("cancelled");
    expect(status.get(leased.assignmentId)).toBe("leased");
    expect(status.get(open.assignmentId)).toBe("queued");
    expect(f.cancelled()).toEqual([
      expect.objectContaining({
        assignmentId: left.assignmentId,
        previousStatus: "queued",
        reason: "requested",
      }),
    ]);
  } finally {
    await f.cleanup();
  }
}, 60_000);

it("cancels sixteen in one cycle and the rest in the next", async () => {
  const f = await endedObligation();
  try {
    for (let index = 0; index < 17; index++)
      await f.stage(ENDED, "normalization_apply", String(index));
    await compactConvergenceWorkforce(f.storage);
    expect(f.cancelled()).toHaveLength(16);
    await compactConvergenceWorkforce(f.storage);
    expect(f.cancelled()).toHaveLength(17);
  } finally {
    await f.cleanup();
  }
}, 60_000);

/** More assignments than retention keeps before it archives; the exact bound is its own. */
const ENOUGH_TO_ARCHIVE = 400;

const busy = (assignmentId: string) => ({
  schemaVersion: 1,
  assignments: [{ assignmentId, code: "workforce_busy" }],
  total: 1,
});

it("leaves and reports an assignment while the workforce lock is held, then cancels it", async () => {
  const f = await endedObligation();
  try {
    await f.stage(ENDED, "normalization_apply", "one");
    await f.stage(ENDED, "assessment", "two");
    const [first] = await listAssignments(f.root);
    const closedConversation = await createAssignment({
      repositoryRoot: f.root,
      taskType: CONVERSATION_TASK_TYPE,
      roleId: "developer",
      acceptanceCriteria: ["The conversation's change passes."],
      verificationSuiteIds: ["knowledge.fixture"],
      expectedPaths: [],
    });
    await f.end(closedConversation.assignmentId);
    const before = f.cancelled();
    const release = await f.lockWorkforce();
    expect(await compactConvergenceWorkforce(f.storage)).toBe(0);
    // All need the one lock, so neither the second nor the closed conversation's is tried, and
    // they cost no second wait.
    expect(await readLeftAssignments(f.root)).toEqual(busy(first!.assignmentId));
    expect(f.cancelled()).toEqual(before);

    await release();
    await compactConvergenceWorkforce(f.storage);
    expect(f.cancelled()).toHaveLength(before.length + 2);
    expect(await readLeftAssignments(f.root)).toBeNull();
  } finally {
    await f.cleanup();
  }
}, 60_000);

it("goes on past an assignment whose cancellation the event store refuses", async () => {
  const f = await endedObligation();
  try {
    await f.stage(ENDED, "normalization_apply", "one");
    await f.stage(ENDED, "assessment", "two");
    const [first] = await listAssignments(f.root);
    vi.spyOn(f.events, "append").mockImplementationOnce(() => {
      throw new Error("database is locked");
    });
    await compactConvergenceWorkforce(f.storage);
    expect(f.cancelled()).toHaveLength(1);
    expect(await readLeftAssignments(f.root)).toEqual({
      schemaVersion: 1,
      assignments: [{ assignmentId: first!.assignmentId, code: "workforce_write_failed" }],
      total: 1,
    });
  } finally {
    await f.cleanup();
  }
}, 60_000);

it("fails when an error is not a refusal of the workforce", async () => {
  const f = await endedObligation();
  try {
    await f.stage(ENDED, "assessment", "one");
    workforce.failure = new Error("disk I/O error");
    await expect(compactConvergenceWorkforce(f.storage)).rejects.toThrow("disk I/O error");
  } finally {
    await f.cleanup();
  }
}, 60_000);

it("leaves old finished assignments while the workforce lock is held, then archives them", async () => {
  const f = await endedObligation();
  try {
    await f.end((await f.stage(ENDED, "normalization_apply", "one")).assignmentId);
    await f.end((await f.stage(ENDED, "assessment", "two")).assignmentId);
    const [first] = await listAssignments(f.root);
    workforce.beside = Array.from({ length: ENOUGH_TO_ARCHIVE }, (_, index) => ({
      ...first!,
      assignmentId: `asg_beside_${index}`,
      convergence: null,
      status: "queued",
      updatedAt: "2099-01-01T00:00:00.000Z",
    }));
    let release = await f.lockWorkforce();
    expect(await compactConvergenceWorkforce(f.storage)).toBe(0);
    expect(await readLeftAssignments(f.root)).toEqual(busy(first!.assignmentId));

    // A lock that already stopped the cancellations is not tried again for the archival.
    await release();
    const left = await f.stage(ENDED, "assessment", "three");
    release = await f.lockWorkforce();
    expect(await compactConvergenceWorkforce(f.storage)).toBe(0);
    expect(await readLeftAssignments(f.root)).toEqual(busy(left.assignmentId));

    await release();
    expect(await compactConvergenceWorkforce(f.storage)).toBe(2);
    expect(await readLeftAssignments(f.root)).toBeNull();
  } finally {
    await f.cleanup();
  }
}, 60_000);
