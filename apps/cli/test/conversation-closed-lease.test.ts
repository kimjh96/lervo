// What a closed conversation whose folder was left still holds (ADR-0700): whether another
// conversation may write the files it committed and push to its branch.
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listConversationWorkspaceGenerations } from "@lervo/agent-workforce";

import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  readHostedLaunchRecords,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  retireHostedWorkspace,
  type WorkspaceRetireEffects,
} from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerClaimHook } from "../src/write-claims.js";
import {
  claimFixture,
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

/** The conversation claims and commits `src/a.ts`, and leaves another repository in an ignored directory. */
async function commitWork(conversation: StartedConversation): Promise<void> {
  expect(await write(conversation, "src/a.ts")).toBe("");
  await mkdir(resolve(conversation.worktree, "src"), { recursive: true });
  await writeFile(resolve(conversation.worktree, "src/a.ts"), "export const a = 'arin';\n");
  await git(conversation.worktree, "commit", "-q", "-am", "arin");
  const nested = resolve(conversation.worktree, "copy.log");
  await git(conversation.worktree, "init", "-q", nested);
  await writeFile(resolve(nested, "only-copy.txt"), "kept\n");
}

/** The real effects, with work taken as finished and no program in the folders. */
function closingEffects(members: readonly string[] = []): WorkspaceRetireEffects {
  const real = hostedWorkspaceRetireEffects();
  return {
    ...real,
    inUse: async () => false,
    membersOf: async () => [...members],
    closing: { ...real.closing, assertFinished: async () => undefined },
  };
}

const close = (conversation: StartedConversation, effects = closingEffects()) =>
  retireHostedWorkspace(conversation.workspaceId, effects, { finished: true, leaveWaitMs: 0 });

const LEFT = { worktree: "kept", branch: "kept" };

const push = (conversation: StartedConversation, branch: string) =>
  claim(conversation, "Bash", { command: `git push origin HEAD:${branch}` });

/** The first conversation's branch with its work, on a remote both conversations push to. */
async function pushedBranch({ root, repository, first, second }: ClaimFixture): Promise<string> {
  const remote = resolve(root, "remote.git");
  await git(root, "init", "-q", "--bare", "--initial-branch", "main", remote);
  await git(repository, "remote", "add", "origin", remote);
  await git(repository, "push", "-q", "-u", "origin", "main");
  await commitWork(first);
  await git(first.worktree, "push", "-q", "-u", "origin", "HEAD");
  const branch = await git(first.worktree, "rev-parse", "--abbrev-ref", "HEAD");
  // Git opens a branch in one folder at a time, so whoever takes it up starts from its commit.
  await git(second.worktree, "switch", "-q", "--detach", branch);
  return branch;
}

/** Opens the conversation again, as a new session in its folder does. */
async function openAgain(conversation: StartedConversation): Promise<void> {
  const path = hostedLaunchRecordsPath();
  const { retiredAt, ...record } = (await latestHostedLaunch(path, conversation.workspaceId))!;
  expect(retiredAt).toBeDefined();
  await recordHostedLaunch(path, record);
}

describe("a closed conversation whose folder was left", () => {
  beforeEach(async () => {
    app = await claimFixture();
  }, 60_000);

  it.each(["ended", "was cut off"])(
    "holds no file after a turn that %s",
    async (how) => {
      const { first, second, repository } = app!;
      await commitWork(first);
      if (how === "ended") await stop(first);
      else expect(await write(second, "src/a.ts")).toContain("is claimed by Arin");
      expect(await close(first)).toMatchObject(LEFT);
      expect(await write(second, "src/a.ts")).toBe("");
      const kept = resolve(first.worktree, "copy.log", "only-copy.txt");
      expect(await readFile(kept, "utf8")).toBe("kept\n");
      // Its records stay until the folder is gone.
      const live = await listConversationWorkspaceGenerations(repository, first.workspaceId);
      expect(live.map((item) => item.state)).not.toContain("removed");
    },
    60_000,
  );

  it("claims again when it is opened again, and is told who holds the file meanwhile", async () => {
    const { first, second } = app!;
    const branch = await pushedBranch(app!);
    await close(first);
    expect(await write(second, "src/b.ts")).toBe("");
    await openAgain(first);
    expect(await write(first, "src/a.ts")).toBe("");
    expect(await write(second, "src/a.ts")).toContain("is claimed by Arin");
    expect(await write(first, "src/b.ts")).toContain("is claimed by Ciel");
    expect(await push(second, branch)).toContain("belongs to the conversation");
  }, 60_000);

  /** The conversation commits `text`, and what the claim hook says to pushing it to `branch`. */
  async function commitAndPush(conversation: StartedConversation, branch: string, text: string) {
    await writeFile(resolve(conversation.worktree, "src/a.ts"), `export const a = '${text}';\n`);
    await git(conversation.worktree, "commit", "-q", "-am", text);
    return push(conversation, branch);
  }

  it("pushes to its own branch when it is opened again", async () => {
    const { first } = app!;
    const branch = await pushedBranch(app!);
    await close(first);
    await openAgain(first);
    expect(await write(first, "src/a.ts")).toBe("");
    expect(await commitAndPush(first, branch, "more")).toBe("");
    await git(first.worktree, "push", "-q", "origin", `HEAD:${branch}`);
  }, 60_000);

  it("is told who took its branch up when it is opened again", async () => {
    const { first, second } = app!;
    const branch = await pushedBranch(app!);
    await close(first);
    expect(await write(second, "src/a.ts")).toBe("");
    expect(await commitAndPush(second, branch, "ciel")).toBe("");
    await git(second.worktree, "push", "-q", "origin", `HEAD:${branch}`);
    await stop(second);
    await openAgain(first);
    expect(await write(first, "src/a.ts")).toBe("");
    const refused = await commitAndPush(first, branch, "arin again");
    expect(refused).toContain("would drop a commit");
    expect(refused).toContain("Ciel");
    // It goes on from there.
    await git(first.worktree, "reset", "-q", "--hard", `origin/${branch}`);
    expect(await commitAndPush(first, branch, "on top")).toBe("");
  }, 60_000);

  it("closes again after a close that died, and goes on working until then", async () => {
    const { first, second } = app!;
    const branch = await pushedBranch(app!);
    const dying = closingEffects();
    dying.markRetired = async () => {
      throw new Error("killed");
    };
    await expect(close(first, dying)).rejects.toThrow("killed");
    expect(await push(second, branch)).toContain("belongs to the conversation");
    expect(await write(first, "src/a.ts")).toBe("");
    expect(await write(second, "src/a.ts")).toContain("is claimed by Arin");
    expect(await close(first)).toMatchObject(LEFT);
    expect(await write(second, "src/a.ts")).toBe("");
    expect(await push(second, branch)).toBe("");
  }, 60_000);

  it("stays open, its files held, when it claims one while it is being closed", async () => {
    const { first, second } = app!;
    await commitWork(first);
    const effects = closingEffects();
    const { state } = effects.closing;
    let looks = 0;
    effects.closing.state = async (worktree) => {
      const found = await state(worktree);
      if (++looks === 2) expect(await write(first, "src/b.ts")).toBe("");
      return found;
    };
    await expect(close(first, effects)).rejects.toMatchObject({ code: "workspace_in_use" });
    expect(await write(second, "src/a.ts")).toContain("is claimed by Arin");
    expect(await write(second, "src/b.ts")).toContain("is claimed by Arin");
  }, 60_000);

  it("keeps its files held for a change Git was told not to look at, but not its branch", async () => {
    const { first, second } = app!;
    const branch = await pushedBranch(app!);
    await git(first.worktree, "update-index", "--assume-unchanged", "src/a.ts");
    await writeFile(resolve(first.worktree, "src/a.ts"), "export const a = 'hidden';\n");
    expect(await close(first)).toMatchObject(LEFT);
    expect(await write(second, "src/a.ts")).toContain("is claimed by Arin");
    expect(await push(second, branch)).toBe("");
  }, 60_000);

  it("ends all its holds and nobody else's when one of its folders is left", async () => {
    const { first, second } = app!;
    const member = await app!.startConversation("Member", "Dara");
    await commitWork(first);
    expect(await write(member, "src/b.ts")).toBe("");
    expect(await write(second, "src/c.ts")).toBe("");
    const other = await app!.startConversation("Other", "Eun");
    // The member's folder holds only what Git holds, so it goes.
    await git(member.worktree, "clean", "-qfdx");
    const effects = closingEffects([member.workspaceId]);
    expect(await close(first, effects)).toMatchObject(LEFT);
    await expect(access(member.worktree)).rejects.toThrow();
    expect(await write(other, "src/a.ts")).toBe("");
    expect(await write(other, "src/b.ts")).toBe("");
    expect(await write(other, "src/c.ts")).toContain("is claimed by Ciel");
  }, 60_000);

  it.each(["its launch record", "the cleanup report"])(
    "lets another agent push to its branch, as %s says, and its folder stays as it was",
    async (known) => {
      const { first, second } = app!;
      const branch = await pushedBranch(app!);
      await stop(first);
      expect(await push(second, branch)).toContain("belongs to the conversation");
      await close(first);
      const before = await git(first.worktree, "rev-parse", "HEAD");
      if (known === "the cleanup report")
        await writeFile(hostedLaunchRecordsPath(), await withoutLaunchesOf(first), { mode: 0o600 });
      expect(await write(second, "src/a.ts")).toBe("");
      await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 'ciel';\n");
      await git(second.worktree, "commit", "-q", "-am", "ciel");
      expect(await push(second, branch)).toBe("");
      await git(second.worktree, "push", "-q", "origin", `HEAD:${branch}`);
      expect(await git(first.worktree, "rev-parse", "HEAD")).toBe(before);
      expect(await git(first.worktree, "status", "--porcelain")).toBe("");
      expect(await readFile(resolve(first.worktree, "src/a.ts"), "utf8")).toContain("arin");
    },
    60_000,
  );

  it("is retired as any other once the owner removes its folder", async () => {
    const { first, repository } = app!;
    await commitWork(first);
    await close(first);
    const effects = { ...hostedWorkspaceRetireEffects(), inUse: async () => false };
    const remove = () => retireHostedWorkspace(first.workspaceId, effects, { leaveWaitMs: 0 });
    // What kept the folder at the close keeps it from the owner's removal too (ADR-0867).
    await expect(remove()).rejects.toMatchObject({ code: "workspace_holds_only_copy" });
    await rm(resolve(first.worktree, "copy.log"), { recursive: true });
    await remove();
    const left = await listConversationWorkspaceGenerations(repository, first.workspaceId);
    expect(left.map((item) => item.state)).toEqual(["removed"]);
  }, 60_000);
});

/** The launch records as they are once the bound dropped the conversation's. */
async function withoutLaunchesOf({ workspaceId }: StartedConversation): Promise<string> {
  const records = (await readHostedLaunchRecords(hostedLaunchRecordsPath())).filter(
    (record) => record.workspaceId !== workspaceId,
  );
  return JSON.stringify({ schemaVersion: 1, records });
}
