// Issue #758: an agent in a conversation worktree moved to a new branch per pull request, and the
// next `lervo workstream update` failed with `missing_current_workstream`, because the workstream
// was bound only to the branch the conversation started on.
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  WORKSTREAM_BRANCH_BINDINGS_PATH,
  WORKSTREAM_CONVERSATION_BINDINGS_PATH,
} from "@lervo/repository-knowledge";

import { runCli } from "../src/main.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

let app: ClaimFixture;

beforeEach(async () => {
  app = await claimFixture();
}, 90_000);

afterEach(async () => {
  await app.cleanup();
});

async function run(cwd: string, args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  });
  return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}

async function current(cwd: string): Promise<{ workstreamId: string; revision: number } | null> {
  const result = await run(cwd, ["workstream", "current", "--json"]);
  expect(result.code, result.stderr).toBe(0);
  return (
    JSON.parse(result.stdout) as { workstream: { workstreamId: string; revision: number } | null }
  ).workstream;
}

const agent = ["--actor", "agent", "--provider", "claude"];

async function update(cwd: string, nextAction: string) {
  return run(cwd, [
    "workstream",
    "update",
    ...agent,
    "--patch",
    JSON.stringify({ nextActions: [nextAction] }),
    "--apply-now",
  ]);
}

async function branchBindings(repository: string) {
  return JSON.parse(
    await readFile(resolve(repository, WORKSTREAM_BRANCH_BINDINGS_PATH), "utf8"),
  ) as {
    schemaVersion: 1;
    defaultBranch: string;
    bindings: Record<string, string>;
  };
}

async function conversationBindings(repository: string) {
  return JSON.parse(
    await readFile(resolve(repository, WORKSTREAM_CONVERSATION_BINDINGS_PATH), "utf8"),
  ) as { schemaVersion: 1; bindings: Array<{ conversationId: string; workstreamId: string }> };
}

describe("a conversation worktree's workstream", () => {
  it("is bound when the workspace starts, so a switch before the first prompt keeps it", async () => {
    const { first, repository } = app;
    const startedOn = await git(first.worktree, "branch", "--show-current");
    const startedWith = (await branchBindings(repository)).bindings[startedOn];
    expect(startedWith).toBeDefined();
    // Nothing has selected the workstream yet: the start itself bound the conversation.
    expect((await conversationBindings(repository)).bindings).toContainEqual({
      conversationId: first.workspaceId,
      workstreamId: startedWith,
    });

    await git(first.worktree, "switch", "-q", "-c", "lervo/before-first-prompt");
    expect(await current(first.worktree)).toMatchObject({ workstreamId: startedWith });
    const updated = await update(first.worktree, "Continue before the first prompt.");
    expect(updated.code, updated.stdout + updated.stderr).toBe(0);
  }, 90_000);

  it("continues on every branch the worktree checks out", async () => {
    const { first, repository } = app;
    const started = (await current(first.worktree))!;
    expect(started).not.toBeNull();
    expect((await conversationBindings(repository)).bindings).toContainEqual({
      conversationId: first.workspaceId,
      workstreamId: started.workstreamId,
    });

    await git(first.worktree, "switch", "-q", "-c", "lervo/second-pull-request");
    expect(await current(first.worktree)).toMatchObject({
      workstreamId: started.workstreamId,
      revision: started.revision,
    });
    const updated = await update(first.worktree, "Open the second pull request.");
    expect(updated.code, updated.stdout + updated.stderr).toBe(0);
    // A reader that knows only branches selects the same workstream on the new branch.
    expect((await branchBindings(repository)).bindings["lervo/second-pull-request"]).toBe(
      started.workstreamId,
    );

    await git(first.worktree, "switch", "-q", "-c", "lervo/third-pull-request");
    expect(await current(first.worktree)).toMatchObject({
      workstreamId: started.workstreamId,
      revision: started.revision + 1,
    });
  }, 90_000);

  it("binds the conversation from its branch binding as an older CLI left it", async () => {
    const { first, repository } = app;
    const started = (await current(first.worktree))!;
    await rm(resolve(repository, WORKSTREAM_CONVERSATION_BINDINGS_PATH));
    const legacy = await branchBindings(repository);
    // Exactly the bytes an older CLI writes: branch keys only.
    await writeFile(resolve(repository, WORKSTREAM_BRANCH_BINDINGS_PATH), JSON.stringify(legacy));

    expect(await current(first.worktree)).toMatchObject({ workstreamId: started.workstreamId });
    expect((await conversationBindings(repository)).bindings).toContainEqual({
      conversationId: first.workspaceId,
      workstreamId: started.workstreamId,
    });
    await git(first.worktree, "switch", "-q", "-c", "lervo/after-upgrade");
    expect(await current(first.worktree)).toMatchObject({ workstreamId: started.workstreamId });
    const after = await branchBindings(repository);
    expect(Object.keys(after)).toEqual(["schemaVersion", "defaultBranch", "bindings"]);
    expect(Object.keys(after.bindings).every((key) => !key.startsWith("wsp_"))).toBe(true);
  }, 90_000);

  it("keeps conversations apart and leaves a plain checkout's branches to themselves", async () => {
    const { first, second, repository } = app;
    const firstWorkstream = (await current(first.worktree))!.workstreamId;
    const secondWorkstream = (await current(second.worktree))!.workstreamId;
    expect(secondWorkstream).not.toBe(firstWorkstream);
    await git(second.worktree, "switch", "-q", "-c", "lervo/retry-follow-up");
    expect(await current(second.worktree)).toMatchObject({ workstreamId: secondWorkstream });

    await git(repository, "switch", "-q", "-c", "plain-feature");
    expect(await current(repository)).toBeNull();
    const refused = await update(repository, "Advance the plain feature.");
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain(
      "[missing_current_workstream] Branch `plain-feature` has no workstream yet",
    );
    expect(refused.stdout).toContain("`lervo workstream start`");
    expect(refused.stdout).not.toContain(repository);
  }, 90_000);

  it("explains a conversation that has no workstream on any branch", async () => {
    const { first, repository } = app;
    const startedOn = await git(first.worktree, "branch", "--show-current");
    await rm(resolve(repository, WORKSTREAM_CONVERSATION_BINDINGS_PATH), { force: true });
    const branches = await branchBindings(repository);
    delete branches.bindings[startedOn];
    await writeFile(resolve(repository, WORKSTREAM_BRANCH_BINDINGS_PATH), JSON.stringify(branches));
    // As #758 left a worktree: the projection was cleared, so nothing here names a workstream.
    await rm(resolve(first.worktree, ".lervo/state/workstreams/current.json"), { force: true });
    await git(first.worktree, "switch", "-q", "-c", "lervo/unbound");

    const refused = await update(first.worktree, "Advance.");
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("This conversation has no workstream yet");
    expect(refused.stdout).not.toContain(first.worktree);
  }, 90_000);
});
