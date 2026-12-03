import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assignmentPath } from "../src/assignment-state.js";
import {
  claimAssignment,
  CONVERSATION_TASK_TYPE,
  createAssignment,
  registerAgent,
  widenConversationLease,
} from "../src/index.js";

const NOW = new Date("2026-12-02T10:00:00.000Z");
const SESSION = `ses_terminal_${"a".repeat(24)}`;
let root = "";
let lockPath = "";
let claim: (beforeLock?: () => void) => Promise<{ addedPaths: string[] }>;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-claim-lock-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_claim_lock_01", now: NOW }));
  const lead = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    responsibilityPaths: ["src"],
  });
  const created = await createAssignment({
    repositoryRoot: root,
    taskType: CONVERSATION_TASK_TYPE,
    roleId: "developer",
    acceptanceCriteria: ["The change passes its verification."],
    verificationSuiteIds: ["project.quick"],
    expectedPaths: [],
    now: NOW,
  });
  const { assignmentId } = await claimAssignment({
    repositoryRoot: root,
    assignmentId: created.assignmentId,
    agentId: lead.agentId,
    sessionId: SESSION,
    leaseDurationMs: 10 * 60_000,
    now: NOW,
  });
  lockPath = (await assignmentPath(root, assignmentId)).lockPath;
  claim = (beforeLock) =>
    widenConversationLease({
      repositoryRoot: root,
      assignmentId,
      agentId: lead.agentId,
      sessionId: SESSION,
      paths: ["src/a.ts"],
      mode: "request",
      detection: "tool",
      claimantWorkspaceId: `wsp_${"1".repeat(24)}`,
      claimPathKey: new Uint8Array(32).fill(7),
      now: new Date(NOW.getTime() + 60_000),
      recordEvent: () => undefined,
      ...(beforeLock === undefined ? {} : { beforeLock }),
    });
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** The scheduler lock as another live writer holds it. */
const hold = () =>
  writeFile(
    lockPath,
    `${JSON.stringify({ schemaVersion: 1, pid: process.pid, hostname: hostname(), createdAt: NOW.toISOString() })}\n`,
    { mode: 0o600 },
  );

describe("a conversation claim and a busy scheduler lock", () => {
  it("waits for a holder that keeps the lock for over a second", async () => {
    await hold();
    const released = new Promise((done) => setTimeout(done, 1_200)).then(() => rm(lockPath));
    expect((await claim()).addedPaths).toEqual(["src/a.ts"]);
    await released;
  }, 20_000);

  it("ends workforce_busy, claiming nothing, when the holder never lets go", async () => {
    await hold();
    const started = performance.now();
    await expect(claim()).rejects.toMatchObject({ code: "workforce_busy" });
    expect(performance.now() - started).toBeGreaterThanOrEqual(3_000);
  }, 20_000);

  it("stops waiting at its caller's own limit, with that limit's reason", async () => {
    await hold();
    let checks = 0;
    const late = Object.assign(new Error("Too little time remains."), { code: "claim_deferred" });
    await expect(
      claim(() => {
        checks += 1;
        if (checks === 3) throw late;
      }),
    ).rejects.toBe(late);
    expect(checks).toBe(3);
  }, 20_000);
});
