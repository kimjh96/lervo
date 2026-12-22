import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assignmentPath } from "../src/assignment-state.js";
import { claimAssignment, createAssignment, listAssignments, registerAgent } from "../src/index.js";
import { AgentWorkforceError } from "../src/types.js";
import { retryConcurrent } from "../src/workforce-state-io.js";

const NOW = new Date("2026-12-22T10:00:00.000Z");
/** Longer than eight tries last with short pauses, and well under the wait's bound. */
const HELD_MS = 1_800;
let root = "";
let agentId = "";
let assignmentId = "";
let lockPath = "";

const create = () =>
  createAssignment({
    repositoryRoot: root,
    taskType: "implementation",
    roleId: "developer",
    acceptanceCriteria: ["The change passes its verification."],
    verificationSuiteIds: ["project.quick"],
    expectedPaths: ["src/a"],
    now: NOW,
  });
const claim = () =>
  claimAssignment({
    repositoryRoot: root,
    assignmentId,
    agentId,
    sessionId: "ses_lock_wait_agent1",
    now: NOW,
  });

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-lock-wait-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lock_wait_0001", now: NOW }));
  ({ agentId } = await registerAgent({ repositoryRoot: root, roleId: "developer" }));
  ({ assignmentId } = await create());
  ({ lockPath } = await assignmentPath(root, assignmentId));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Holds the scheduler lock as another live writer does. */
const hold = () =>
  writeFile(
    lockPath,
    `${JSON.stringify({ schemaVersion: 1, pid: process.pid, hostname: hostname(), createdAt: NOW.toISOString() })}\n`,
    { mode: 0o600 },
  );
/** Lets the lock go after `HELD_MS`, while the operation under test waits for it. */
async function whileHeld<T>(operation: () => Promise<T>): Promise<T> {
  await hold();
  const released = new Promise((done) => setTimeout(done, HELD_MS)).then(() => rm(lockPath));
  const [result] = await Promise.all([operation(), released]);
  return result;
}

describe("a workforce transition and a lock another writer holds", () => {
  it("creates an assignment once the holder lets go", async () => {
    expect((await whileHeld(create)).status).toBe("queued");
  }, 20_000);

  it("claims an assignment once the holder lets go", async () => {
    expect((await whileHeld(claim)).status).toBe("leased");
  }, 20_000);

  it("ends workforce_busy, changing nothing, when the holder never lets go", async () => {
    await hold();
    const before = await listAssignments(root);
    await expect(create()).rejects.toMatchObject({ code: "workforce_busy" });
    expect(await listAssignments(root)).toEqual(before);
  }, 20_000);

  it("rereads a conflict that stays a bounded number of times", async () => {
    let tries = 0;
    const stable = new AgentWorkforceError("agent_state_conflict", "The agent is retired.");
    await expect(
      retryConcurrent(() => {
        tries += 1;
        return Promise.reject(stable);
      }),
    ).rejects.toBe(stable);
    expect(tries).toBe(8);
  });
});
