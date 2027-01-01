import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AgentWorkforceError,
  CONVERSATION_TASK_TYPE,
  listAgents,
  listAssignments,
  listConversationChangedPaths,
  readConversationChangedPaths,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";

import { runAgentCommand } from "../src/agent-command.js";
import { claimLogPath } from "../src/claim-log.js";
import { claimWriterSessionId } from "../src/claim-conversation.js";
import { reconcileConversationTurn } from "../src/conversation-turn-reconciliation.js";
import {
  reconcileExitedSession,
  reconcileWaitingSession,
} from "../src/hosted-session-reconciliation.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { HELD_MESSAGE_SHOWN } from "../src/terminal-stop-decision.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import {
  clearTurnCheckWait,
  turnCheckWaitOf,
  turnCheckWaitsPath,
} from "../src/turn-check-waits.js";
import { answerClaimHook } from "../src/write-claims.js";
import {
  claimFixture,
  eventsOf,
  git,
  leaveUnreadableRemovedWorkspace,
  type ClaimFixture,
} from "./conversation-claim-fixture.js";

/** A failure the next claim's widening meets, so its write goes ahead unclaimed. */
const widening = vi.hoisted(() => ({ failure: null as Error | null }));
vi.mock("@lervo/agent-workforce", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/agent-workforce")>();
  return {
    ...actual,
    widenConversationLease: (input: Parameters<typeof actual.widenConversationLease>[0]) => {
      const failure = widening.failure;
      widening.failure = null;
      return failure === null ? actual.widenConversationLease(input) : Promise.reject(failure);
    },
  };
});

let app: ClaimFixture;

beforeEach(async () => {
  widening.failure = null;
  app = await claimFixture();
}, 60_000);

afterEach(async () => {
  await app.cleanup();
});

/** What the hook prints for a `Write` of `path`, relative to the session's worktree. */
function write(sessionId: string, worktree: string, path: string) {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: sessionId,
      tool_name: "Write",
      tool_input: { file_path: resolve(worktree, path), content: "x" },
      tool_use_id: "toolu_1",
      cwd: worktree,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  return answerClaimHook(parsed, "claude", worktree);
}

/** What the `Stop` hook prints in the session's worktree. */
async function stop(sessionId: string, worktree: string, stopHookActive = false) {
  const stdout: string[] = [];
  const exitCode = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: worktree,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: sessionId,
          stop_hook_active: stopHookActive,
        }),
    },
    { createTerminalStageObservation },
  );
  expect(exitCode).toBe(0);
  // ADR-0827: a Stop that does not block prints nothing.
  const answer = stdout.join("");
  return answer === "" ? null : (JSON.parse(answer) as { decision?: string; reason?: string });
}

async function conversationAssignment(agentId: string): Promise<WorkforceAssignment> {
  return (await listAssignments(app.repository)).find(
    (item) => item.taskType === CONVERSATION_TASK_TYPE && item.lease?.agentId === agentId,
  )!;
}

/** Moves the lead's lease to expire at `expiresAt`, as time passing would. */
async function setLeaseExpiry(agentId: string, expiresAt: Date): Promise<void> {
  const assignment = await conversationAssignment(agentId);
  const home = await resolveRepositoryCoordinationHome(app.repository);
  const path = resolve(home.workforce, "assignments", `${assignment.assignmentId}.json`);
  const value = JSON.parse(await readFile(path, "utf8")) as WorkforceAssignment;
  value.lease = {
    ...value.lease!,
    acquiredAt: new Date(expiresAt.getTime() - 10 * 60_000).toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

/** The claim log's entries of a session, with their states, oldest first. */
function claimLogStates(sessionId: string) {
  const database = new DatabaseSync(claimLogPath(), { readOnly: true });
  try {
    return database
      .prepare(
        "SELECT decision, code, paths, tool_use_id, state FROM claims WHERE session_id = ? ORDER BY rowid",
      )
      .all(sessionId)
      .map((row) => {
        const entry = row as Record<string, string | null>;
        return {
          decision: entry.decision,
          code: entry.code,
          paths: JSON.parse(entry.paths!) as string[],
          toolUseId: entry.tool_use_id,
          state: entry.state,
        };
      });
  } finally {
    database.close();
  }
}

async function changedPathsOf(workspaceId: string): Promise<string[] | undefined> {
  const records = await listConversationChangedPaths(app.repository);
  return [...records.values()].find((record) => record.conversationId === workspaceId)?.paths;
}

describe("reconciliation at the turn's end", () => {
  it("records the changed paths, claims the conflict-free part, and blocks the Stop once", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    // The second conversation writes without a claim, as a formatter or `node -e` would.
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    await writeFile(resolve(second.worktree, "debug.log"), "ignored\n");
    await mkdir(resolve(second.worktree, ".lervo/state"), { recursive: true });
    await writeFile(resolve(second.worktree, ".lervo/state/notes.json"), "{}\n");

    const answer = await stop(second.sessionId, second.worktree);
    expect(answer?.decision).toBe("block");
    expect(answer?.reason).toBe(
      `Lervo found changes in this turn that conflict with other work. \`src/a.ts\` is claimed by Arin (Developer) in "Log format". Two agents changing one path in parallel conflict when their work integrates. Do not write these paths another way. Give @Arin the change you need with \`lervo work assign --message <text>\`, or put what waits on it on a record of yours with \`lervo work assign\`. Lervo checks again when this turn ends: what still conflicts then stays unresolved, and sealing waits until it resolves.\n\n${HELD_MESSAGE_SHOWN}`,
    );
    expect(await changedPathsOf(second.workspaceId)).toEqual(["src/a.ts", "src/b.ts"]);
    expect((await conversationAssignment(second.leadAgentId)).expectedPaths).toEqual(["src/b.ts"]);
    expect(await eventsOf(app.repository, "assignment.lease.widened")).toMatchObject([
      { payload: { cause: "claim", expectedPathCount: 1 } },
      { payload: { cause: "reconcile", expectedPathCount: 1, addedPathCount: 1 } },
    ]);
    expect(await eventsOf(app.repository, "assignment.claim.refused")).toMatchObject([
      {
        payload: {
          code: "path_leased",
          holderAgentId: first.leadAgentId,
          holderWorkspaceId: first.workspaceId,
          detection: "reconcile",
        },
      },
    ]);
    expect(claimLogStates(second.sessionId)).toEqual([
      {
        decision: "deny",
        code: "path_leased",
        paths: ["src/a.ts"],
        toolUseId: null,
        state: "refused",
      },
    ]);

    // The second run lets the turn end, and what still conflicts becomes unresolved once.
    expect(await stop(second.sessionId, second.worktree, true)).toBeNull();
    expect(claimLogStates(second.sessionId)).toMatchObject([{ state: "unresolved" }]);
    expect(await eventsOf(app.repository, "assignment.claim.refused")).toHaveLength(1);

    // The first conversation's own changes never conflict with its claims.
    await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 3;\n");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
  });

  it("lets a turn end that conflicts with nothing, and claims nothing while the gate is closed", async () => {
    const { first, second } = app;
    vi.stubEnv("LERVO_COORDINATION", "0");
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(await changedPathsOf(second.workspaceId)).toBeUndefined();
    expect((await conversationAssignment(second.leadAgentId)).expectedPaths).toEqual([]);

    vi.stubEnv("LERVO_COORDINATION", "1");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect((await conversationAssignment(second.leadAgentId)).expectedPaths).toEqual(["src/b.ts"]);
    // A committed change still counts against the generation's base.
    await git(second.worktree, "add", "-A");
    await git(second.worktree, "commit", "-m", "b");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(await changedPathsOf(second.workspaceId)).toEqual(["src/b.ts"]);
    expect(await changedPathsOf(first.workspaceId)).toBeUndefined();
  });

  it("claims what changed without opening a removed workspace's record", async () => {
    const { second } = app;
    await leaveUnreadableRemovedWorkspace(app.repository);
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect((await conversationAssignment(second.leadAgentId)).expectedPaths).toEqual(["src/b.ts"]);
  });

  it("records a new file in a new untracked directory as the file, so it holds no more", async () => {
    const { first, second } = app;
    await mkdir(resolve(second.worktree, "notes"));
    await writeFile(resolve(second.worktree, "notes/canary.md"), "canary\n");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(await changedPathsOf(second.workspaceId)).toEqual(["notes/canary.md"]);
    expect((await conversationAssignment(second.leadAgentId)).expectedPaths).toEqual([
      "notes/canary.md",
    ]);
    // Another conversation still writes beside it.
    expect(await write(first.sessionId, first.worktree, "notes/other.md")).toBe("");
  });

  it("refuses an undecided claim as unverified, and the turn's end still claims what changed", async () => {
    const { first } = app;
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect(await write(first.sessionId, first.worktree, "src/e.ts")).toMatch(
      /claim_unverified|workforce_busy/u,
    );
    // A change made another way, such as by the owner, is claimed at the turn's end.
    await writeFile(resolve(first.worktree, "src/e.ts"), "export const e = 1;\n");
    expect(claimLogStates(first.sessionId)).toMatchObject([
      { decision: "deny", code: "claim_unverified", paths: ["src/e.ts"], state: "refused" },
    ]);
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    expect((await conversationAssignment(first.leadAgentId)).expectedPaths).toEqual(["src/e.ts"]);
  });
});

describe("a conversation's lease over time", () => {
  it("keeps changed bytes holding after the lease expires, and the lead comes back to its lease", async () => {
    const { first, second } = app;
    await writeFile(resolve(first.worktree, "src/c.ts"), "export const c = 1;\n");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    expect((await conversationAssignment(first.leadAgentId)).expectedPaths).toEqual(["src/c.ts"]);
    await setLeaseExpiry(first.leadAgentId, new Date(Date.now() - 60_000));

    // The lease no longer holds `src/c.ts`, but the first conversation's change does.
    const refused = JSON.parse(await write(second.sessionId, second.worktree, "src/c.ts")) as {
      hookSpecificOutput: { permissionDecisionReason: string };
    };
    expect(refused.hookSpecificOutput.permissionDecisionReason).toContain(
      `\`src/c.ts\` has an uncommitted change by Arin (Developer): Lervo sees \`src/c.ts\` untracked in Arin's worktree \`${first.worktree}\`.`,
    );

    // The lead's next claim reacquires its lease under the next generation and keeps its paths.
    expect(await write(first.sessionId, first.worktree, "src/d.ts")).toBe("");
    const regenerated = await conversationAssignment(first.leadAgentId);
    expect(regenerated.expectedPaths).toEqual(["src/c.ts", "src/d.ts"]);
    expect(regenerated.lease).toMatchObject({ generation: 2 });
    expect(Date.parse(regenerated.lease!.expiresAt)).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect(await eventsOf(app.repository, "assignment.claimed")).toContainEqual(
      expect.objectContaining({ payload: expect.objectContaining({ generation: 2 }) }),
    );
  });

  it("renews the lease at the turn's end once less than 5 minutes remain", async () => {
    const { first } = app;
    await setLeaseExpiry(first.leadAgentId, new Date(Date.now() + 2 * 60_000));
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    const renewed = await conversationAssignment(first.leadAgentId);
    expect(Date.parse(renewed.lease!.expiresAt)).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect(renewed.lease!.generation).toBe(1);
    expect(await eventsOf(app.repository, "assignment.lease.renewed")).toHaveLength(1);
  });

  it("reconciles a lead's exit, leaving what still conflicts unresolved", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
    const exited = await reconcileExitedSession(second.sessionId);
    expect(exited.blockReason).toBeNull();
    expect(exited.reconciliation).toMatchObject({
      status: "reconciled",
      conflicts: [{ code: "path_leased", paths: ["src/a.ts"] }],
    });
    expect(await changedPathsOf(second.workspaceId)).toEqual(["src/a.ts"]);
    expect(claimLogStates(second.sessionId)).toMatchObject([
      { decision: "deny", paths: ["src/a.ts"], toolUseId: null, state: "unresolved" },
    ]);
    // A session no conversation launched reconciles nothing.
    expect(await reconcileExitedSession("unknown-session")).toEqual({
      blockReason: null,
      reconciliation: null,
    });
  });
});

describe("conflicts that persist, and changes that are not the conversation's", () => {
  it("blocks a persisting conflict once, and resolves it when the path returns to its base", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
    expect((await stop(second.sessionId, second.worktree))?.decision).toBe("block");
    expect(await stop(second.sessionId, second.worktree, true)).toBeNull();
    expect(claimLogStates(second.sessionId)).toMatchObject([{ state: "unresolved" }]);

    // The next turn's end finds the same conflict: no second entry, event, or block.
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(claimLogStates(second.sessionId)).toHaveLength(1);
    expect(await eventsOf(app.repository, "assignment.claim.refused")).toHaveLength(1);

    await git(second.worktree, "checkout", "--", "src/a.ts");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(claimLogStates(second.sessionId)).toMatchObject([{ state: "resolved" }]);
  });

  it("measures from where the branch last met its target, so merged upstream work never counts", async () => {
    const { second } = app;
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    await git(second.worktree, "add", "-A");
    await git(second.worktree, "commit", "-m", "b");
    await writeFile(resolve(app.repository, "src/up.ts"), "export const up = 1;\n");
    await git(app.repository, "add", "src/up.ts");
    await git(app.repository, "commit", "-m", "upstream");
    await git(second.worktree, "merge", "--no-edit", "main");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(await changedPathsOf(second.workspaceId)).toEqual(["src/b.ts"]);
  });

  it("measures past an upstream that is configured but gone, never before the generation's base", async () => {
    const { second } = app;
    await git(app.repository, "remote", "add", "origin", resolve(app.root, "gone.git"));
    await git(app.repository, "config", "branch.main.remote", "origin");
    await git(app.repository, "config", "branch.main.merge", "refs/heads/main");
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    await git(second.worktree, "add", "-A");
    await git(second.worktree, "commit", "-m", "b");
    await writeFile(resolve(app.repository, "src/up.ts"), "export const up = 1;\n");
    await git(app.repository, "add", "src/up.ts");
    await git(app.repository, "commit", "-m", "upstream");
    await git(second.worktree, "merge", "--no-edit", "main");
    expect(await stop(second.sessionId, second.worktree)).toBeNull();
    expect(await changedPathsOf(second.workspaceId)).toEqual(["src/b.ts"]);
  });

  it("blocks the first Stop when it could not check the turn's changes, and lets the second end it", async () => {
    const { first } = app;
    const turn = (final: boolean) =>
      reconcileConversationTurn({
        provider: "claude",
        providerSessionId: first.sessionId,
        workingDirectory: first.worktree,
        final,
        deadline: performance.now() + 3_000,
        reconciliationPorts: { changedPaths: async () => null },
      });
    const blocked = await turn(false);
    expect(blocked.reconciliation).toMatchObject({
      status: "deferred",
      code: "reconcile_unavailable",
    });
    expect(blocked.blockReason).toContain(
      "Lervo could not finish checking this turn's changes against other conversations' work (reconcile_unavailable)",
    );
    // The agent is told to commit what is finished, never to wait on the owner (#819).
    expect(blocked.blockReason).toContain("Commit the work that is finished now");
    expect(blocked.blockReason).not.toContain("tell the owner");
    expect((await turn(true)).blockReason).toBeNull();
  });

  it("records a turn that ends unchecked for the resident, and drops it once a Stop checks (#819)", async () => {
    const { first } = app;
    await writeFile(resolve(first.worktree, "src/f.ts"), "export const f = 1;\n");
    const path = turnCheckWaitsPath();
    // The listing finished and the claim failed: the wait names what is uncommitted.
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect(await stop(first.sessionId, first.worktree, true)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).toMatchObject({
      workspaceId: first.workspaceId,
      code: "workforce_busy",
      uncommittedPaths: ["src/f.ts"],
      uncommittedCount: 1,
    });
    // A first Stop that blocks records nothing: the turn goes on, and its next Stop checks.
    await clearTurnCheckWait(path, first.sessionId);
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect((await stop(first.sessionId, first.worktree))?.decision).toBe("block");
    expect(await turnCheckWaitOf(path, first.sessionId)).toBeNull();
    // A failure that names what to do shows it where the turn is held.
    const remedy = "Remove /home/scheduler.lock and try again.";
    widening.failure = new AgentWorkforceError("workforce_lock_left", remedy, { remedy });
    expect((await stop(first.sessionId, first.worktree))?.reason).toMatch(
      /\(workforce_lock_left\).*Remove \/home\/scheduler\.lock and try again\./su,
    );
    // A turn that ends checked drops an earlier wait.
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect(await stop(first.sessionId, first.worktree, true)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).not.toBeNull();
    expect(await stop(first.sessionId, first.worktree, true)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).toBeNull();
  });

  it("holds no Stop of a suspended agent, and records its unchecked work as waiting for its resume (pli_d1aae995)", async () => {
    const { first } = app;
    // Committed work holds nothing (ADR-0679), so the worktree has nothing uncommitted.
    await writeFile(resolve(first.worktree, "src/g.ts"), "export const g = 1;\n");
    await git(first.worktree, "add", "-A");
    await git(first.worktree, "commit", "-m", "g");
    const { revision } = (await listAgents(app.repository)).find(
      (agent) => agent.agentId === first.leadAgentId,
    )!;
    const errors: string[] = [];
    const suspended = await runAgentCommand(
      [
        ...["status", "--agent", first.leadAgentId, "--status", "suspended"],
        ...["--revision", `${revision}`, "--write"],
      ],
      {
        cwd: app.repository,
        stdout: () => undefined,
        stderr: (message) => errors.push(message),
      },
    );
    expect(suspended, errors.join("")).toBe(0);
    const path = turnCheckWaitsPath();
    // The claim after the listing refuses the suspended agent until it is resumed.
    expect(await reconcileWaitingSession(first.sessionId)).toEqual({
      blockReason: null,
      reconciliation: { status: "deferred", code: "agent_suspended", uncommittedPaths: [] },
    });
    // Nothing blocks, so no second Stop follows; the wait stays for the check that narrows the lease.
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).toMatchObject({
      code: "agent_suspended",
      uncommittedPaths: [],
    });
    // Uncommitted work stays unchecked until the resume, so its first Stop blocks nothing either:
    // the agent can do nothing about it. The wait names the work.
    await writeFile(resolve(first.worktree, "src/h.ts"), "export const h = 1;\n");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).toMatchObject({
      code: "agent_suspended",
      uncommittedPaths: ["src/h.ts"],
    });
  });

  it("leaves a clean turn whose claim failed waiting, so the resident's check narrows the lease (Bora, #1844)", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 9;\n");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    await git(first.worktree, "add", "-A");
    await git(first.worktree, "commit", "-m", "a");
    const path = turnCheckWaitsPath();
    // The worktree is clean, but the claim that would narrow the lease fails once.
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    expect(await turnCheckWaitOf(path, first.sessionId)).toMatchObject({
      code: "workforce_busy",
      uncommittedPaths: [],
    });
    // The committed path is still leased until the resident's check narrows it.
    expect(await write(second.sessionId, second.worktree, "src/a.ts")).toContain("claimed by Arin");
    const checked = await reconcileWaitingSession(first.sessionId);
    expect(checked).toMatchObject({
      blockReason: null,
      reconciliation: { status: "reconciled", releasedPaths: ["src/a.ts"] },
    });
    expect(await write(second.sessionId, second.worktree, "src/a.ts")).toBe("");
  });

  it("checks a waiting session for the resident and records no conflict its agent has not seen", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
    const checked = await reconcileWaitingSession(second.sessionId);
    expect(checked.reconciliation).toMatchObject({
      status: "reconciled",
      uncommittedPaths: ["src/a.ts"],
      conflicts: [{ code: "path_leased", paths: ["src/a.ts"] }],
    });
    // The conflict comes back for the agent to handle when it resumes, and the claim log keeps
    // no entry for it: if Lervo's turn never reaches the agent, its next Stop still blocks.
    expect(checked.blockReason).toContain("`src/a.ts` is claimed by Arin (Developer)");
    expect(claimLogStates(second.sessionId)).toEqual([]);
    const next = await stop(second.sessionId, second.worktree);
    expect(next?.decision).toBe("block");
    expect(next?.reason).toContain("`src/a.ts` is claimed by Arin (Developer)");
  });

  it("names a conflict the turn's first Stop already blocked on when the resident checks", async () => {
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
    // The first Stop blocks on the conflict and records it; the final one could not check.
    expect((await stop(second.sessionId, second.worktree))?.decision).toBe("block");
    expect(claimLogStates(second.sessionId)).toMatchObject([{ state: "refused" }]);
    const checked = await reconcileWaitingSession(second.sessionId);
    // Never "nothing conflicts" while a known conflict remains.
    expect(checked.blockReason).toContain("`src/a.ts` is claimed by Arin (Developer)");
    expect(claimLogStates(second.sessionId)).toMatchObject([{ state: "refused" }]);
  });

  it("settles nothing against a reconciliation that overflowed, and reports the overflow", async () => {
    const { first } = app;
    widening.failure = new AgentWorkforceError("workforce_busy", "busy");
    expect(await write(first.sessionId, first.worktree, "src/e.ts")).toMatch(
      /claim_unverified|workforce_busy/u,
    );
    const head = await git(first.worktree, "rev-parse", "HEAD");
    const flat = Array.from(
      { length: 10_001 },
      (_, index) => `f${String(index).padStart(5, "0")}.ts`,
    );
    const turn = await reconcileConversationTurn({
      provider: "claude",
      providerSessionId: first.sessionId,
      workingDirectory: first.worktree,
      final: true,
      deadline: performance.now() + 3_000,
      reconciliationPorts: {
        changedPaths: async () => ({ paths: flat, uncommittedPaths: flat, measuredFrom: head }),
      },
    });
    expect(turn.reconciliation).toMatchObject({
      status: "reconciled",
      overflow: true,
      claimedPaths: [],
    });
    expect(claimLogStates(first.sessionId)).toMatchObject([{ state: "refused" }]);
    expect(await readConversationChangedPaths(app.repository, first.workspaceId)).toMatchObject({
      total: 10_001,
      heldEntries: 10_000,
      overflow: true,
    });
  });
});

describe("which writer session a claim uses", () => {
  const lead = { agentId: "agt_lead", writerSessionId: "ses_terminal_new" };
  const now = new Date("2026-11-27T10:00:00.000Z");
  const lease = (sessionId: string, minutes: number, agentId = "agt_lead") => ({
    agentId,
    sessionId,
    expiresAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
  });

  it("keeps a live lease of the lead whichever of its sessions claims, and takes an expired one", () => {
    expect(claimWriterSessionId(lead, lease("ses_terminal_old", 5), now)).toBe("ses_terminal_old");
    expect(claimWriterSessionId(lead, lease("ses_terminal_old", -1), now)).toBe("ses_terminal_new");
    expect(claimWriterSessionId(lead, lease("ses_other", 5, "agt_other"), now)).toBe(
      "ses_terminal_new",
    );
    expect(claimWriterSessionId({ ...lead, writerSessionId: null }, lease("ses_x", -1), now)).toBe(
      "ses_x",
    );
    expect(claimWriterSessionId({ ...lead, writerSessionId: null }, null, now)).toBe("");
  });
});
