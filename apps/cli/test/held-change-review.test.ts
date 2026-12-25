// A path is held for another agent only while that agent's own worktree has an uncommitted change
// on it that the integration target does not already have (#811, #819).
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CONVERSATION_TASK_TYPE,
  listAssignments,
  listConversationChangedPaths,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";

import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

let app: ClaimFixture;

beforeEach(async () => {
  app = await claimFixture();
}, 60_000);

afterEach(async () => {
  await app.cleanup();
});

/** The reason the hook gives for a `Write` of `path`, or null when it lets the write through. */
async function refusal(sessionId: string, worktree: string, path: string): Promise<string | null> {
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
  const answer = await answerClaimHook(parsed, "claude", worktree);
  if (answer === "") return null;
  return (JSON.parse(answer) as { hookSpecificOutput: { permissionDecisionReason: string } })
    .hookSpecificOutput.permissionDecisionReason;
}

/** The `Stop` hook of `sessionId`, run with `cwd` as its working directory. */
async function stop(sessionId: string, cwd: string): Promise<{ decision?: string } | null> {
  const stdout: string[] = [];
  const exitCode = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, stop_hook_active: true }),
    },
    { createTerminalStageObservation },
  );
  expect(exitCode).toBe(0);
  const text = stdout.join("");
  return text === "" ? null : (JSON.parse(text) as { decision?: string });
}

/** Lets the lead's lease lapse, so only its recorded changes can hold its paths. */
async function expireLease(agentId: string): Promise<void> {
  const assignment = (await listAssignments(app.repository)).find(
    (item) => item.taskType === CONVERSATION_TASK_TYPE && item.lease?.agentId === agentId,
  )!;
  const home = await resolveRepositoryCoordinationHome(app.repository);
  const path = resolve(home.workforce, "assignments", `${assignment.assignmentId}.json`);
  const value = JSON.parse(await readFile(path, "utf8")) as WorkforceAssignment;
  const expiresAt = new Date(Date.now() - 60_000);
  value.lease = {
    ...value.lease!,
    acquiredAt: new Date(expiresAt.getTime() - 10 * 60_000).toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

/** The first conversation's recorded changes: its uncommitted `src/a.ts`, its lease lapsed. */
async function firstHoldsA(): Promise<void> {
  const { first } = app;
  await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 2;\n");
  expect(await stop(first.sessionId, first.worktree)).toBeNull();
  await expireLease(first.leadAgentId);
}

async function recordOf(workspaceId: string) {
  const records = await listConversationChangedPaths(app.repository);
  const [recordId, record] = [...records].find(([, item]) => item.conversationId === workspaceId)!;
  return { recordId, record };
}

describe("a recorded change holds only while the holder's worktree still has it", () => {
  it("refuses while the change is uncommitted, naming the holder's worktree and the change", async () => {
    await firstHoldsA();
    const reason = await refusal(app.second.sessionId, app.second.worktree, "src/a.ts");
    expect(reason).toContain(
      `\`src/a.ts\` has an uncommitted change by Arin (Developer): Lervo sees \`src/a.ts\` modified in Arin's worktree \`${app.first.worktree}\`.`,
    );
  });

  it("holds as recorded when Lervo cannot look at the holder's worktree, or Git answers for another", async () => {
    await firstHoldsA();
    const couldNotLook = `Lervo could not look at Arin's worktree \`${app.first.worktree}\` just now.`;
    // The worktree's `.git` is gone, so Git cannot answer there.
    await rm(resolve(app.first.worktree, ".git"));
    const failed = await refusal(app.second.sessionId, app.second.worktree, "src/a.ts");
    expect(failed).toContain("`src/a.ts` was changed by Arin (Developer)");
    expect(failed).toContain(couldNotLook);

    // A repository around the worktree answers for itself, which never releases the path.
    await git(dirname(app.first.worktree), "init", "--quiet");
    expect(await refusal(app.second.sessionId, app.second.worktree, "src/a.ts")).toContain(
      couldNotLook,
    );
  });

  it("lets the write through once the holder committed the change, before its next turn end", async () => {
    await firstHoldsA();
    await git(app.first.worktree, "commit", "-am", "a is 2");
    expect(await refusal(app.second.sessionId, app.second.worktree, "src/a.ts")).toBeNull();
  });

  it("lets the write through when the same patch is on the integration target under another commit", async () => {
    await firstHoldsA();
    // Another change to the path lands on `main`: the holder's own change still holds.
    await writeFile(resolve(app.repository, "src/a.ts"), "export const a = 3;\n");
    await git(app.repository, "commit", "-am", "a is 3");
    expect(await refusal(app.second.sessionId, app.second.worktree, "src/a.ts")).toContain(
      "Lervo sees `src/a.ts` modified",
    );

    // The holder's bytes land on `main` by another commit; its worktree still shows them uncommitted.
    await writeFile(resolve(app.repository, "src/a.ts"), "export const a = 2;\n");
    await git(app.repository, "commit", "-am", "a is 2, landed by another change");
    expect(await git(app.first.worktree, "status", "--porcelain")).toBe("M src/a.ts");
    expect(await refusal(app.second.sessionId, app.second.worktree, "src/a.ts")).toBeNull();
  });

  it("lets the write through when an earlier release's record names a committed path", async () => {
    const { first, second } = app;
    // An earlier release recorded the whole changed set, committed paths included (#811).
    await writeFile(resolve(first.worktree, "src/b.ts"), "export const b = 1;\n");
    await git(first.worktree, "add", "src/b.ts");
    await git(first.worktree, "commit", "-m", "b");
    expect(await stop(first.sessionId, first.worktree)).toBeNull();
    await expireLease(first.leadAgentId);
    const { recordId, record } = await recordOf(first.workspaceId);
    expect(record.paths).toEqual(["src/b.ts"]);
    const { uncommittedPaths: _paths, uncommittedOverflow: _overflow, ...earlier } = record;
    const home = await resolveRepositoryCoordinationHome(app.repository);
    await writeFile(
      resolve(home.workforce, "conversation-changes", `${recordId}.json`),
      `${JSON.stringify(earlier, null, 2)}\n`,
      { mode: 0o600 },
    );

    expect(await refusal(second.sessionId, second.worktree, "src/b.ts")).toBeNull();
  });

  it("never attributes the writer's change to a teammate whose session ran in the writer's worktree", async () => {
    const { first, second } = app;
    // The writer's uncommitted change, then the teammate's turn ends while its working directory
    // is the writer's worktree, as after a read-only command it ran there.
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 4;\n");
    expect(await stop(first.sessionId, second.worktree)).toBeNull();
    expect((await recordOf(first.workspaceId)).record.paths).toEqual([]);
    await expireLease(first.leadAgentId);

    expect(await refusal(second.sessionId, second.worktree, "src/a.ts")).toBeNull();
  });
});
