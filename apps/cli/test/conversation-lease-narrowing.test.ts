// A conversation's lease narrows at its turn's end to what the generation still changes (Lervo
// ADE coordination, "How the lease narrows"), on 2026-11-29's field case: a path committed and
// merged into main kept another conversation's claim refused for more than 30 minutes.
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONVERSATION_TASK_TYPE,
  listAssignments,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";

import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, eventsOf, git, type ClaimFixture } from "./conversation-claim-fixture.js";

let app: ClaimFixture | undefined;

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

/** What the claim hook prints for a `Write` of `path`, relative to the session's worktree. */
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
async function stop(sessionId: string, worktree: string): Promise<string> {
  const stdout: string[] = [];
  const exitCode = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: worktree,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, stop_hook_active: false }),
    },
    { createTerminalStageObservation },
  );
  expect(exitCode).toBe(0);
  return stdout.join("");
}

async function leasedPaths(fixture: ClaimFixture, agentId: string): Promise<string[]> {
  const assignment = (await listAssignments(fixture.repository)).find(
    (item: WorkforceAssignment) =>
      item.taskType === CONVERSATION_TASK_TYPE && item.lease?.agentId === agentId,
  );
  return assignment!.expectedPaths;
}

function denialReason(answer: string): string {
  return (JSON.parse(answer) as { hookSpecificOutput: { permissionDecisionReason: string } })
    .hookSpecificOutput.permissionDecisionReason;
}

describe("a conversation's lease at its turn's end", () => {
  it("releases a committed path once it is merged into main, so another conversation can claim it", async () => {
    app = await claimFixture();
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/citations.toml")).toBe("{}\n");
    await writeFile(resolve(first.worktree, "src/citations.toml"), "[[citation]]\n");
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual(["src/citations.toml"]);

    // Committed but not merged: the change still holds the path, as it should.
    await git(first.worktree, "add", "-A");
    await git(first.worktree, "commit", "-m", "citations");
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual(["src/citations.toml"]);
    expect(
      denialReason(await write(second.sessionId, second.worktree, "src/citations.toml")),
    ).toContain(
      "`src/citations.toml` was changed by Arin (Developer), and that change is not sealed yet.",
    );

    // Merged into main: the next turn's end finds nothing changed and releases the path.
    const branch = await git(first.worktree, "rev-parse", "--abbrev-ref", "HEAD");
    await git(app.repository, "merge", "--no-edit", "--no-ff", branch);
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual([]);
    expect(await write(second.sessionId, second.worktree, "src/citations.toml")).toBe("{}\n");
    expect(await leasedPaths(app, second.leadAgentId)).toEqual(["src/citations.toml"]);
    // A writer at schema 16 narrows without the schema 18 event.
    expect(await eventsOf(app.repository, "assignment.lease.narrowed")).toEqual([]);
  }, 60_000);

  it("releases a path the turn claimed but never wrote, and records the narrowing at schema 18", async () => {
    app = await claimFixture(18);
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("{}\n");
    expect(await write(first.sessionId, first.worktree, "src/b.ts")).toBe("{}\n");
    await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 2;\n");
    expect(denialReason(await write(second.sessionId, second.worktree, "src/b.ts"))).toContain(
      "or try again after Arin's current turn ends.",
    );

    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual(["src/a.ts"]);
    expect(await eventsOf(app.repository, "assignment.lease.narrowed")).toMatchObject([
      { payload: { expectedPathCount: 1, removedPathCount: 1, cause: "reconcile" } },
    ]);
    expect(await write(second.sessionId, second.worktree, "src/b.ts")).toBe("{}\n");
    expect(denialReason(await write(second.sessionId, second.worktree, "src/a.ts"))).toContain(
      "`src/a.ts` was changed by Arin (Developer)",
    );
  }, 60_000);
});
