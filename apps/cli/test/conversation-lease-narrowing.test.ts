// A conversation's lease narrows at its turn's end to what the generation still has uncommitted,
// and only uncommitted changes hold (ADR-0679), on 2026-11-29's field case: a path committed and
// merged into main kept another conversation's claim refused for more than 30 minutes. Where two
// conversations then commit to one file, Git decides when their branches merge.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONVERSATION_TASK_TYPE,
  listAssignments,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";

import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";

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

/** What the claim hook prints for a `Bash` call of `command` in the session's worktree. */
function shell(sessionId: string, worktree: string, command: string) {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: sessionId,
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: "toolu_2",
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

async function commitAll(worktree: string, message: string): Promise<void> {
  await git(worktree, "add", "-A");
  await git(worktree, "commit", "-q", "-m", message);
}

/** Merges a conversation's branch into main, as its pull request's merge would. */
async function merge(repository: string, worktree: string): Promise<void> {
  const branch = await git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  await git(repository, "merge", "--no-edit", "--no-ff", branch);
}

/** Lets a lead's lease lapse, as its idle session would, so only its changes still hold. */
async function setLeaseExpired(fixture: ClaimFixture, agentId: string): Promise<void> {
  const assignment = (await listAssignments(fixture.repository)).find(
    (item) => item.taskType === CONVERSATION_TASK_TYPE && item.lease?.agentId === agentId,
  )!;
  const home = await resolveRepositoryCoordinationHome(fixture.repository);
  const path = resolve(home.workforce, "assignments", `${assignment.assignmentId}.json`);
  const value = JSON.parse(await readFile(path, "utf8")) as WorkforceAssignment;
  value.lease = { ...value.lease!, expiresAt: new Date(Date.now() - 60_000).toISOString() };
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function denialReason(answer: string): string {
  return (JSON.parse(answer) as { hookSpecificOutput: { permissionDecisionReason: string } })
    .hookSpecificOutput.permissionDecisionReason;
}

describe("a conversation's lease at its turn's end", () => {
  it("releases a committed path at the next Stop, so another conversation can claim it", async () => {
    app = await claimFixture();
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/citations.toml")).toBe("{}\n");
    await writeFile(resolve(first.worktree, "src/citations.toml"), "[[citation]]\n");
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual(["src/citations.toml"]);
    // Uncommitted, the change holds the path for every other conversation.
    expect(
      denialReason(await write(second.sessionId, second.worktree, "src/citations.toml")),
    ).toContain("or try again after Arin commits that change and Arin's current turn ends.");

    // Committed mid-turn: the changes file still says uncommitted until Arin's turn ends, and the
    // refusal says so rather than claiming the change is uncommitted now (Orin, #747).
    await commitAll(first.worktree, "citations");
    expect(
      denialReason(await write(second.sessionId, second.worktree, "src/citations.toml")),
    ).toContain(
      "`src/citations.toml` was changed by Arin (Developer), and that change was not committed as of Arin's last turn end.",
    );

    // Committed, with nothing uncommitted left: the turn's end releases it, merged or not.
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual([]);
    expect(await write(second.sessionId, second.worktree, "src/citations.toml")).toBe("{}\n");
    expect(await leasedPaths(app, second.leadAgentId)).toEqual(["src/citations.toml"]);
    // A writer at schema 16 narrows without the schema 18 event.
    expect(await eventsOf(app.repository, "assignment.lease.narrowed")).toEqual([]);

    // The first conversation writing the path again claims it again, and an uncommitted change
    // of the second refuses it.
    await writeFile(resolve(second.worktree, "src/citations.toml"), "[[citation]]\nkian = 1\n");
    expect(await stop(second.sessionId, second.worktree)).toBe("{}\n");
    await setLeaseExpired(app, second.leadAgentId);
    expect(
      denialReason(await write(first.sessionId, first.worktree, "src/citations.toml")),
    ).toContain(
      "`src/citations.toml` was changed by Ciel (Developer), and that change was not committed as of Ciel's last turn end.",
    );
  }, 60_000);

  it("releases an expired lease's directory and file when its branch has nothing beyond main", async () => {
    // The Discord conversation of 2026-11-29 (`wsp_37ef1af3`): its merged branch and clean worktree
    // kept `apps/node-runtime/test` and `scripts/code-convention-reviews.json` leased, and each
    // reacquisition kept them.
    app = await claimFixture();
    const { first, second } = app;
    expect(
      await shell(first.sessionId, first.worktree, "rm -rf src/test && touch src/reviews.json"),
    ).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual(["src/reviews.json", "src/test"]);
    await setLeaseExpired(app, first.leadAgentId);

    // The turn's end reacquires the lease under the next generation and narrows it to nothing.
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await leasedPaths(app, first.leadAgentId)).toEqual([]);
    expect(await write(second.sessionId, second.worktree, "src/test/health.test.ts")).toBe("{}\n");
    expect(await write(second.sessionId, second.worktree, "src/reviews.json")).toBe("{}\n");
  }, 60_000);

  it("leaves overlapping commits of one file to Git, which stops the second merge", async () => {
    app = await claimFixture();
    const { first, second } = app;
    expect(await write(first.sessionId, first.worktree, "src/a.ts")).toBe("{}\n");
    await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 'arin';\n");
    await commitAll(first.worktree, "arin");
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await write(second.sessionId, second.worktree, "src/a.ts")).toBe("{}\n");
    await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 'ciel';\n");
    await commitAll(second.worktree, "ciel");
    expect(await stop(second.sessionId, second.worktree)).toBe("{}\n");

    await merge(app.repository, first.worktree);
    // The second branch's overlapping commit stops as a conflict instead of replacing the first.
    await expect(merge(app.repository, second.worktree)).rejects.toThrow();
    expect(await git(app.repository, "diff", "--name-only", "--diff-filter=U")).toBe("src/a.ts");
    await git(app.repository, "merge", "--abort");
    expect(await readFile(resolve(app.repository, "src/a.ts"), "utf8")).toBe(
      "export const a = 'arin';\n",
    );
    expect(await readFile(resolve(second.worktree, "src/a.ts"), "utf8")).toBe(
      "export const a = 'ciel';\n",
    );
  }, 60_000);

  it("lands both commits when they change separate parts of one file", async () => {
    app = await claimFixture();
    const { first, second } = app;
    const lines = ["one", "two", "three", "four", "five", "six", "seven"];
    await writeFile(resolve(app.repository, "src/list.txt"), `${lines.join("\n")}\n`);
    await commitAll(app.repository, "list");
    for (const conversation of [first, second])
      await git(conversation.worktree, "merge", "--no-edit", "main");
    const edit = async (worktree: string, index: number, value: string) => {
      const changed = [...lines];
      changed[index] = value;
      await writeFile(resolve(worktree, "src/list.txt"), `${changed.join("\n")}\n`);
      await commitAll(worktree, value);
    };
    expect(await write(first.sessionId, first.worktree, "src/list.txt")).toBe("{}\n");
    await edit(first.worktree, 0, "ONE");
    expect(await stop(first.sessionId, first.worktree)).toBe("{}\n");
    expect(await write(second.sessionId, second.worktree, "src/list.txt")).toBe("{}\n");
    await edit(second.worktree, 6, "SEVEN");
    expect(await stop(second.sessionId, second.worktree)).toBe("{}\n");

    await merge(app.repository, first.worktree);
    await merge(app.repository, second.worktree);
    expect(await readFile(resolve(app.repository, "src/list.txt"), "utf8")).toBe(
      "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n",
    );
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
