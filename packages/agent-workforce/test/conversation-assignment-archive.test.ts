// Lervo ADE coordination, "Archiving": a closed conversation's assignment leaves the folder every
// write claim lists under the workforce lock.
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { copyPrepared } from "@lervo/prepared-folder";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { RepositoryCoordinationRecords } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import {
  archiveConversationAssignments,
  claimAssignment,
  CONVERSATION_TASK_TYPE,
  createAssignment,
  listAgents,
  listAssignments,
  overConversationAssignments,
  recordConversationWorkspaceGeneration,
  registerAgent,
  retireConversation,
  WORKFORCE_LOCK_FILE,
} from "../src/index.js";
import { acquireLock } from "../src/workforce-lock.js";

const roots: string[] = [];
const PROJECT_ID = "prj_conversation_archive";
const DIGEST = `sha256:${"a".repeat(64)}`;
const CONVERSATION = `wsp_${"1".repeat(24)}`;
const GONE = { hostAbsent: true, gitMetadataAbsent: true };

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function prepareTeam(root: string): Promise<void> {
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
  await RepositoryCoordinationRecords.open(root);
  await registerAgent({ repositoryRoot: root, roleId: "developer" });
}

/** A project with an agent that leads conversations. */
async function team() {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-conversation-archive-"));
  roots.push(directory);
  const root = resolve(directory, "repository");
  await copyPrepared("conversation-archive", root, prepareTeam);
  const { home } = await RepositoryCoordinationRecords.open(root);
  const [lead] = await listAgents(root);
  if (lead === undefined) throw new Error("The prepared project has no agent.");
  const assignment = (options: { taskType?: string; dependencyIds?: string[] } = {}) =>
    createAssignment({
      repositoryRoot: root,
      taskType: options.taskType ?? CONVERSATION_TASK_TYPE,
      roleId: "developer",
      acceptanceCriteria: ["The conversation's change passes."],
      verificationSuiteIds: ["project.quick"],
      expectedPaths: options.taskType === undefined ? [] : ["src"],
      ...(options.dependencyIds === undefined ? {} : { dependencyIds: options.dependencyIds }),
    });
  /** The conversation's next generation, on an assignment of its own. */
  const open = async (conversationId = CONVERSATION, generation = 1) => {
    const { assignmentId } = await assignment();
    await recordConversationWorkspaceGeneration({
      repositoryRoot: root,
      conversationId,
      generation,
      repositoryInstanceId: home.repositoryInstanceId,
      projectId: PROJECT_ID,
      assignmentId,
      agentId: lead.agentId,
      leaseGeneration: 1,
      host: { kind: "git", version: "1.0.0", nativeInstanceDigest: null },
      baseCommit: "a".repeat(40),
      integrationTargetDigest: DIGEST,
      creationPlanId: `wpl_${"1".repeat(24)}`,
      markerHash: DIGEST,
      pathDigest: `sha256:${conversationId.slice(4).repeat(3).slice(0, 64)}`,
      ownerWorkspacePath: `/workspaces/${conversationId}`,
      inspection: { hostInspected: true, markerMatched: true, checkoutClean: true },
      now: new Date(),
    });
    return assignmentId;
  };
  const close = (conversationId = CONVERSATION) =>
    retireConversation({ repositoryRoot: root, conversationId, checkout: GONE });
  const claim = (assignmentId: string) =>
    claimAssignment({
      repositoryRoot: root,
      assignmentId,
      agentId: lead.agentId,
      sessionId: `ses_${"a".repeat(24)}`,
    });
  /** Marks an assignment finished in its file, and changes nothing else that Lervo keeps. */
  const end = async (assignmentId: string) => {
    const path = fileOf(home.workforce, "assignments", assignmentId);
    const value = JSON.parse(await readFile(path, "utf8")) as object;
    await writeFile(path, JSON.stringify({ ...value, status: "cancelled" }));
  };
  return { root, home, assignment, open, close, claim, end };
}

const fileOf = (workforce: string, folder: string, assignmentId: string) =>
  resolve(workforce, folder, `${assignmentId}.json`);

const listed = async (root: string) =>
  (await listAssignments(root)).map(({ assignmentId }) => assignmentId);

it("moves a closed conversation's assignment, byte for byte, out of what a claim lists", async () => {
  const { root, home, open, close } = await team();
  const closed = await open();
  const standing = await open(`wsp_${"2".repeat(24)}`);
  await close();
  const bytes = await readFile(fileOf(home.workforce, "assignments", closed));
  expect(await overConversationAssignments(root)).toEqual([closed]);
  expect(await archiveConversationAssignments({ repositoryRoot: root })).toEqual([closed]);
  // The archive let the workforce lock go: this fails at once while anyone holds it.
  await (
    await acquireLock(resolve(home.workforce, WORKFORCE_LOCK_FILE), new Date())
  )();
  expect(await listed(root)).toEqual([standing]);
  expect(await readFile(fileOf(home.workforce, "assignments-archived", closed))).toEqual(bytes);
  expect(await overConversationAssignments(root)).toEqual([]);
});

it("keeps an assignment that is leased, unfinished, needed, half closed, or no conversation's", async () => {
  const { root, assignment, open, close, claim, end } = await team();
  const leased = await open();
  await claim(leased);
  const needed = await open(`wsp_${"2".repeat(24)}`);
  await assignment({ dependencyIds: [needed] });
  await close(`wsp_${"2".repeat(24)}`);
  // Closing ends the assignment first, so a close that stopped there left its generation standing.
  const halfClosed = await open(`wsp_${"3".repeat(24)}`);
  await end(halfClosed);
  await end((await assignment({ taskType: "implementation" })).assignmentId);
  const { assignmentId: finishedLeased } = await assignment();
  await claim(finishedLeased);
  await end(finishedLeased);
  const before = await listed(root);
  expect(await overConversationAssignments(root)).toEqual([]);
  expect(await archiveConversationAssignments({ repositoryRoot: root })).toEqual([]);
  expect(await listed(root)).toEqual(before);
});

it("leaves a conversation that is opened again its own new assignment", async () => {
  const { root, open, close, claim } = await team();
  await open();
  await close();
  await archiveConversationAssignments({ repositoryRoot: root });
  const next = await open(CONVERSATION, 2);
  expect(await listed(root)).toEqual([next]);
  expect((await claim(next)).status).toBe("leased");
  expect((await close()).cancelledAssignmentIds).toEqual([next]);
});

it("moves nothing while another process holds the lock, and moves it afterwards", async () => {
  const { root, home, open, close } = await team();
  const closed = await open();
  await close();
  const lock = resolve(home.workforce, WORKFORCE_LOCK_FILE);
  await writeFile(lock, "", { mode: 0o600 });
  await expect(archiveConversationAssignments({ repositoryRoot: root })).rejects.toMatchObject({
    code: "workforce_busy",
  });
  expect(await listed(root)).toEqual([closed]);
  await rm(lock);
  expect(await archiveConversationAssignments({ repositoryRoot: root })).toEqual([closed]);
});

it("keeps the 2,000 archived assignments that ended last, and no other file of the folder is touched", async () => {
  const { root, home, open, close } = await team();
  const closed = await open();
  await close();
  const archive = resolve(home.workforce, "assignments-archived");
  await mkdir(archive, { recursive: true });
  const old = Array.from({ length: 2_000 }, (_, at) => `asn_${String(at).padStart(24, "0")}.json`);
  await Promise.all(
    old.map(async (name, at) => {
      await writeFile(resolve(archive, name), "{}");
      await utimes(resolve(archive, name), 1_000_000 + at, 1_000_000 + at);
    }),
  );
  await writeFile(resolve(archive, "note.txt"), "kept");
  await archiveConversationAssignments({ repositoryRoot: root });
  const kept = await readdir(archive);
  expect(kept).toHaveLength(2_001);
  expect(kept).toEqual(expect.arrayContaining(["note.txt", `${closed}.json`, old[1]!]));
  expect(kept).not.toContain(old[0]!);
});
