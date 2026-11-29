import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  claimAssignment,
  CONVERSATION_TASK_TYPE,
  createAssignment,
  readAssignment,
  registerAgent,
  widenConversationLease,
  type ConversationLeaseEvent,
  type ConversationLeaseNarrowing,
  type WidenConversationLeaseInput,
} from "../src/index.js";

const roots: string[] = [];
const NOW = new Date("2026-11-29T21:00:00.000Z");
const LATER = new Date(NOW.getTime() + 60_000);
const KEY = new Uint8Array(32).fill(7);
const LEAD_SESSION = `ses_terminal_${"a".repeat(24)}`;
const OWN_WORKSPACE = `wsp_${"1".repeat(24)}`;

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

/** A conversation whose lease holds `held`, claimed by a request at `NOW`. */
async function conversationHolding(held: string[]) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lease-narrowing-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({ root, projectId: "prj_lease_narrowing_01", now: NOW }),
  );
  const lead = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    responsibilityPaths: ["src"],
  });
  const created = await createAssignment({
    repositoryRoot: root,
    taskType: CONVERSATION_TASK_TYPE,
    roleId: "developer",
    acceptanceCriteria: ["The conversation's sealed change passes its verification."],
    verificationSuiteIds: ["project.quick"],
    expectedPaths: [],
    now: NOW,
  });
  await claimAssignment({
    repositoryRoot: root,
    assignmentId: created.assignmentId,
    agentId: lead.agentId,
    sessionId: LEAD_SESSION,
    leaseDurationMs: 10 * 60_000,
    now: NOW,
  });
  const base = {
    repositoryRoot: root,
    assignmentId: created.assignmentId,
    agentId: lead.agentId,
    sessionId: LEAD_SESSION,
    claimantWorkspaceId: OWN_WORKSPACE,
    claimPathKey: KEY,
    recordEvent: () => undefined,
  };
  await widenConversationLease({
    ...base,
    paths: held,
    mode: "request",
    detection: "tool",
    now: NOW,
  });
  const assignment = await readAssignment(root, created.assignmentId);
  /** A reconciliation at `LATER` of `paths`, narrowing to `narrowing` when given. */
  const reconcile = (
    paths: string[],
    narrowing: ConversationLeaseNarrowing | undefined,
    events: ConversationLeaseEvent[],
    overrides: Partial<WidenConversationLeaseInput> = {},
  ) =>
    widenConversationLease({
      ...base,
      paths,
      mode: "reconcile",
      regenerate: true,
      ...(narrowing === undefined ? {} : { narrowing }),
      recordEvent: (event) => {
        events.push(event);
      },
      now: LATER,
      ...overrides,
    });
  return { root, lead, assignment, reconcile };
}

/** Another agent's write claim over `paths`, which a live conversation lease over them refuses. */
async function otherClaim(root: string, paths: string[]) {
  const agent = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    responsibilityPaths: ["src"],
  });
  const created = await createAssignment({
    repositoryRoot: root,
    taskType: "implementation",
    roleId: "developer",
    acceptanceCriteria: ["The other change passes."],
    verificationSuiteIds: ["project.quick"],
    expectedPaths: paths,
    now: LATER,
  });
  return claimAssignment({
    repositoryRoot: root,
    assignmentId: created.assignmentId,
    agentId: agent.agentId,
    sessionId: "ses_other_session_01",
    now: LATER,
  });
}

describe("narrowing a conversation lease at its turn's end", () => {
  it("releases the entries no changed path overlaps, so another agent can claim them", async () => {
    const { root, assignment, reconcile } = await conversationHolding([
      "src/a.ts",
      "src/b.ts",
      "src/net",
      "src/ir/__init__.py",
    ]);
    await expect(otherClaim(root, ["src/b.ts"])).rejects.toMatchObject({
      code: "assignment_path_conflict",
    });
    const events: ConversationLeaseEvent[] = [];
    const changedPaths = ["src/a.ts", "src/ir", "src/net/retry.ts"];
    const result = await reconcile(
      changedPaths,
      { changedPaths, revision: assignment.revision },
      events,
    );

    expect(result).toMatchObject({
      status: "widened",
      addedPaths: ["src/ir"],
      releasedPaths: ["src/b.ts"],
      refusals: [],
    });
    // A held directory around a changed file, and a held file inside a changed directory, stay.
    expect(result.assignment.expectedPaths).toEqual(["src/a.ts", "src/ir", "src/net"]);
    expect(result.assignment.lease).toMatchObject({
      generation: assignment.lease!.generation,
      leaseId: assignment.lease!.leaseId,
    });
    expect(result.assignment.revision).toBe(assignment.revision + 2);
    expect(events.map((event) => event.type)).toEqual([
      "assignment.lease.narrowed",
      "assignment.lease.widened",
    ]);
    expect(events[0]!.payload).toEqual({
      assignmentId: assignment.assignmentId,
      agentId: assignment.lease!.agentId,
      leaseGeneration: assignment.lease!.generation,
      revision: assignment.revision + 1,
      expectedPathDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      expectedPathCount: 3,
      removedPathCount: 1,
      cause: "reconcile",
      occurredAt: LATER.toISOString(),
    });
    expect(JSON.stringify(events[0])).not.toContain("src/b.ts");
    await expect(otherClaim(root, ["src/b.ts"])).resolves.toMatchObject({ status: "leased" });
    await expect(otherClaim(root, ["src/a.ts"])).rejects.toMatchObject({
      code: "assignment_path_conflict",
    });
  });

  it("releases every entry when the turn's changes are all integrated, keeping the expiry", async () => {
    const { root, assignment, reconcile } = await conversationHolding(["src/citations.toml"]);
    const events: ConversationLeaseEvent[] = [];
    const result = await reconcile([], { changedPaths: [], revision: assignment.revision }, events);
    expect(result).toMatchObject({ status: "covered", releasedPaths: ["src/citations.toml"] });
    expect(result.assignment.expectedPaths).toEqual([]);
    expect(result.assignment.lease!.expiresAt).toBe(assignment.lease!.expiresAt);
    expect(events.map((event) => [event.type, event.payload])).toEqual([
      [
        "assignment.lease.narrowed",
        expect.objectContaining({ expectedPathCount: 0, removedPathCount: 1 }),
      ],
    ]);
    await expect(otherClaim(root, ["src/citations.toml"])).resolves.toMatchObject({
      status: "leased",
    });
  });

  it("narrows nothing once a claim moved the revision after the changes were listed", async () => {
    const { assignment, reconcile } = await conversationHolding(["src/a.ts", "src/b.ts"]);
    const events: ConversationLeaseEvent[] = [];
    const result = await reconcile(
      ["src/a.ts"],
      { changedPaths: ["src/a.ts"], revision: assignment.revision - 1 },
      events,
    );
    expect(result).toMatchObject({ status: "covered", releasedPaths: [] });
    expect(result.assignment.expectedPaths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(events).toEqual([]);
  });

  it("keeps every entry when the narrowing's event fails, and still widens", async () => {
    const { root, assignment, reconcile } = await conversationHolding(["src/b.ts"]);
    const events: ConversationLeaseEvent[] = [];
    const result = await reconcile(
      ["src/a.ts"],
      { changedPaths: ["src/a.ts"], revision: assignment.revision },
      events,
      {
        recordEvent: (event) => {
          if (event.type === "assignment.lease.narrowed")
            throw new Error("event store unavailable");
          events.push(event);
        },
      },
    );
    expect(result).toMatchObject({
      status: "widened",
      addedPaths: ["src/a.ts"],
      releasedPaths: [],
    });
    expect((await readAssignment(root, assignment.assignmentId)).expectedPaths).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(events.map((event) => event.type)).toEqual(["assignment.lease.widened"]);
  });

  it("narrows the lease a lead reacquired after it expired", async () => {
    const { assignment, reconcile } = await conversationHolding(["src/a.ts", "src/b.ts"]);
    const events: ConversationLeaseEvent[] = [];
    const result = await reconcile(
      ["src/a.ts"],
      { changedPaths: ["src/a.ts"], revision: assignment.revision },
      events,
      { now: new Date(NOW.getTime() + 11 * 60_000) },
    );
    expect(result).toMatchObject({ leaseRegenerated: true, releasedPaths: ["src/b.ts"] });
    expect(result.assignment.expectedPaths).toEqual(["src/a.ts"]);
    expect(result.assignment.lease!.generation).toBe(assignment.lease!.generation + 1);
    expect(events.map((event) => event.type)).toEqual([
      "assignment.claimed",
      "assignment.lease.narrowed",
    ]);
  });

  it("narrows only in a reconciliation", async () => {
    const { reconcile, assignment } = await conversationHolding(["src/a.ts"]);
    await expect(
      reconcile(["src/b.ts"], { changedPaths: [], revision: assignment.revision }, [], {
        mode: "request",
        detection: "tool",
      }),
    ).rejects.toMatchObject({ code: "assignment_invalid" });
    await expect(
      reconcile([], { changedPaths: ["../outside"], revision: assignment.revision }, []),
    ).rejects.toMatchObject({ code: "assignment_invalid" });
  });
});
