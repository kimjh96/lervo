// What a closed conversation whose folder was left still holds (ADR-0700): whether another
// conversation may write the files it committed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONVERSATION_TASK_TYPE,
  listAssignments,
  listConversationWorkspaceGenerations,
} from "@lervo/agent-workforce";

import { retireHostedWorkspace } from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerClaimHook } from "../src/write-claims.js";
import {
  claimFixture,
  eventsOf,
  git,
  type ClaimFixture,
  type StartedConversation,
} from "./conversation-claim-fixture.js";

let app: ClaimFixture | undefined;

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

/** What the claim hook prints for a tool call in the conversation's worktree. */
function claim(conversation: StartedConversation, tool: string, input: Record<string, unknown>) {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: conversation.sessionId,
      tool_name: tool,
      tool_input: input,
      tool_use_id: "toolu_1",
      cwd: conversation.worktree,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  return answerClaimHook(parsed, "claude", conversation.worktree);
}

const write = (conversation: StartedConversation, path: string) =>
  claim(conversation, "Write", { file_path: resolve(conversation.worktree, path), content: "x" });

async function stop({ sessionId, worktree }: StartedConversation): Promise<void> {
  const exitCode = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: worktree,
      stdout: () => undefined,
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, stop_hook_active: false }),
    },
    { createTerminalStageObservation },
  );
  expect(exitCode).toBe(0);
}

/** The conversation claims and commits `src/a.ts`, and leaves an ignored file of its own. */
async function commitWork(conversation: StartedConversation): Promise<void> {
  expect(await write(conversation, "src/a.ts")).toBe("{}\n");
  await mkdir(resolve(conversation.worktree, "src"), { recursive: true });
  await writeFile(resolve(conversation.worktree, "src/a.ts"), "export const a = 'arin';\n");
  await git(conversation.worktree, "commit", "-q", "-am", "arin");
  await writeFile(resolve(conversation.worktree, "only-copy.log"), "kept\n");
}

/** Closes the conversation with the real effects, its work taken as finished. */
async function close(conversation: StartedConversation): Promise<void> {
  const real = hostedWorkspaceRetireEffects();
  const result = await retireHostedWorkspace(
    conversation.workspaceId,
    {
      ...real,
      inUse: async () => false,
      closing: { ...real.closing, assertFinished: async () => undefined },
    },
    { finished: true, leaveWaitMs: 0 },
  );
  expect(result).toMatchObject({ worktree: "kept", branch: "kept" });
  expect(await readFile(resolve(conversation.worktree, "only-copy.log"), "utf8")).toBe("kept\n");
}

async function assignmentOf(fixture: ClaimFixture, agentId: string) {
  return (await listAssignments(fixture.repository)).find(
    (item) => item.taskType === CONVERSATION_TASK_TYPE && item.assigneeAgentId === agentId,
  )!;
}

describe("a closed conversation whose folder was left", () => {
  it("holds no file after a turn that ended", async () => {
    app = await claimFixture();
    await commitWork(app.first);
    await stop(app.first);
    await close(app.first);
    expect(await write(app.second, "src/a.ts")).toBe("{}\n");
  }, 60_000);

  it("holds no file after a turn that was cut off", async () => {
    app = await claimFixture();
    await commitWork(app.first);
    expect(await write(app.second, "src/a.ts")).toContain("is claimed by Arin");
    await close(app.first);
    expect(await write(app.second, "src/a.ts")).toBe("{}\n");
    expect(await assignmentOf(app, app.first.leadAgentId)).toMatchObject({
      status: "cancelled",
      lease: null,
    });
    expect(await eventsOf(app.repository, "assignment.cancelled")).toHaveLength(1);
    // Its records stay until the folder is gone, and its late write takes nothing back.
    const live = await listConversationWorkspaceGenerations(app.repository, app.first.workspaceId);
    expect(live.map((item) => item.state)).not.toContain("removed");
    expect(await write(app.first, "src/a.ts")).not.toBe("{}\n");
    expect(await write(app.second, "src/a.ts")).toBe("{}\n");
  }, 60_000);

  it("is retired as any other once the owner removes its folder", async () => {
    app = await claimFixture();
    await commitWork(app.first);
    await close(app.first);
    const effects = { ...hostedWorkspaceRetireEffects(), inUse: async () => false };
    await retireHostedWorkspace(app.first.workspaceId, effects, { leaveWaitMs: 0 });
    const left = await listConversationWorkspaceGenerations(app.repository, app.first.workspaceId);
    expect(left.map((item) => item.state)).toEqual(["removed"]);
    expect(await eventsOf(app.repository, "assignment.cancelled")).toHaveLength(1);
  }, 60_000);
});
