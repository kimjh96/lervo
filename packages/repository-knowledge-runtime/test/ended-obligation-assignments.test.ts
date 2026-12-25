import { rm } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import {
  claimAssignment,
  createConvergenceAssignment,
  listAssignments,
} from "@lervo/agent-workforce";
import { sha256, stableId } from "@lervo/repository-knowledge";
import { resolveRoleContract } from "@lervo/roles";
import { recordConvergenceWorkforceEvent } from "../src/workforce-event.js";
import { compactConvergenceWorkforce } from "../src/workforce-retention.js";
import { fixture } from "./fixture.js";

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
    cancelled: () =>
      f.events.list({ types: ["assignment.cancelled"] }).map((event) => event.payload),
    cleanup: async () => {
      vi.restoreAllMocks();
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
