// `room.join` continues the session of an agent that runs, when the session host names it
// (Lervo ADE rooms, "Several sessions of one agent"), and what a repeated join does.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { advertisedCoreRequestNames } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAgent } from "@lervo/agent-workforce";

import { commandAnswer } from "../src/core-link-commands.js";
import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import {
  agentSessionRecords,
  hostedLaunchRecordsPath,
  memberWorkspacesOf,
  recordHostedLaunch,
  roomSessionRecords,
} from "../src/hosted-launch-records.js";
import { listWorkspaces } from "../src/workspace-list-service.js";
import { runCli } from "../src/main.js";
import { startWorkspaceFromInstruction } from "../src/workspace-launch-service.js";
import { joinWorkspaceRoom, MAXIMUM_RUNNING_SESSIONS } from "../src/workspace-room.js";

const execute = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, ...arguments_: string[]): Promise<void> {
  await execute("git", ["-C", root, ...arguments_]);
}

const quiet = (cwd: string, stdout: string[] = []) => ({
  stdout,
  io: {
    cwd,
    stdout: (message: string) => stdout.push(message),
    stderr: () => undefined,
    stdin: async () => "",
  },
});

/** A registered repository with a committed project manifest, and a stub `claude`. */
async function repository(): Promise<{ root: string; projectId: string }> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-room-running-")));
  roots.push(root);
  const app = resolve(root, "app");
  const state = resolve(root, "state");
  const bin = resolve(root, "bin");
  await mkdir(app);
  await mkdir(bin);
  await writeFile(resolve(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(root, "workspaces"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(root, "claude"));
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  await git(app, "init", "--initial-branch", "main");
  await git(app, "config", "user.email", "lervo-test@example.invalid");
  await git(app, "config", "user.name", "Lervo Test");
  await writeFile(resolve(app, "README.md"), "app\n");
  expect(await runCli(["init", "--root", app, "--name", "app"], quiet(root).io)).toBe(0);
  await git(app, "add", "-A");
  await git(app, "commit", "-m", "base");
  const registered = quiet(root);
  const registry = resolve(state, "repositories.json");
  const register = ["repository", "register", "--root", app, "--registry", registry];
  expect(await runCli([...register, "--write", "--json"], registered.io)).toBe(0);
  const { registration } = JSON.parse(registered.stdout.join("")) as {
    registration: { projectId: string };
  };
  return { root: app, projectId: registration.projectId };
}

const IDLE = "00000000-0000-4000-8000-00000000bbbb";

/**
 * A conversation where the researcher has two sessions in its member workspace: the one that
 * works, and a newer record for a session that sits idle, as when the interface reopened a lane.
 */
async function twoSessions() {
  const app = await repository();
  const lead = await registerAgent({
    repositoryRoot: app.root,
    roleId: "developer",
    origin: "team",
  });
  const researcher = await registerAgent({
    repositoryRoot: app.root,
    roleId: "researcher",
    origin: "team",
  });
  const started = await startWorkspaceFromInstruction({
    instruction: "Add a health check endpoint.",
    repository: app.projectId,
    participants: [lead.agentId],
  });
  const workspaceId = started.workspaceId;
  const working = await joinWorkspaceRoom({
    workspaceId,
    agentId: researcher.agentId,
    instruction: "Is the Retry-After header in seconds?",
  });
  const path = hostedLaunchRecordsPath();
  const [member] = await agentSessionRecords(path, workspaceId, researcher.agentId);
  await recordHostedLaunch(path, {
    ...member!,
    sessionId: IDLE,
    preparedAt: new Date(Date.parse(member!.preparedAt) + 60_000).toISOString(),
  });
  const newest = async () =>
    (await roomSessionRecords(path, workspaceId)).find(
      (record) => record.agentId === researcher.agentId,
    )?.sessionId;
  return { workspaceId, agentId: researcher.agentId, working: working.sessionId, newest };
}

describe("room.join for an agent with several sessions in the conversation", () => {
  it("continues the session that runs, with or without a turn, and its newest record otherwise", async () => {
    const { workspaceId, agentId, working, newest } = await twoSessions();
    expect(await newest()).toBe(IDLE);

    // Without the list, and with a list that names none of the agent's sessions: as before.
    expect((await joinWorkspaceRoom({ workspaceId, agentId })).sessionId).toBe(IDLE);
    const other = ["11111111-1111-4111-8111-111111111111"];
    expect(
      (await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds: other })).sessionId,
    ).toBe(IDLE);

    // The session host runs the working session, among the sessions of other conversations.
    const runningSessionIds = [...other, working];
    const joined = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds });
    expect(joined).toMatchObject({ sessionId: working, resumed: true, agentId });
    expect(joined.launch.arguments).toEqual(expect.arrayContaining(["--resume", working]));
    // The record it prepared makes the working session the agent's newest.
    expect(await newest()).toBe(working);

    // A join that carries a turn continues it too, and starts no other session.
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      ...(await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId)).find(
        (record) => record.agentId === agentId,
      )!,
      sessionId: IDLE,
      preparedAt: new Date(Date.now() + 120_000).toISOString(),
    });
    const withTurn = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
      runningSessionIds,
    });
    expect(withTurn).toMatchObject({ sessionId: working, resumed: true });
  });

  it("chooses among several running sessions the one that works, else the one prepared last", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const runningSessionIds = [IDLE, working];
    // The core has decoded neither, as after it started: the record prepared last decides.
    const nothing = { working: () => null };
    const byRecord = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds }, nothing);
    expect(byRecord.sessionId).toBe(IDLE);

    const asked: string[][] = [];
    const room = {
      working: (_workspaceId: string, _agentId: string, sessionIds: readonly string[]) => {
        asked.push([...sessionIds]);
        return working;
      },
    };
    const byWork = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds }, room);
    expect(byWork.sessionId).toBe(working);
    // The core is asked about the agent's running sessions here, oldest record first, and no
    // others.
    expect(asked).toEqual([[working, IDLE]]);
  });

  it("ignores a list that is no array of session IDs or is too long, and still joins", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const tooLong = Array.from({ length: MAXIMUM_RUNNING_SESSIONS + 1 }, () => working);
    for (const runningSessionIds of [working, { 0: working }, tooLong, [7, null]])
      expect((await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds })).sessionId).toBe(
        IDLE,
      );
    const atBound = tooLong.slice(1);
    expect(
      (await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds: atBound })).sessionId,
    ).toBe(working);
  });
});

describe("room.join for a session the delivery names", () => {
  it("continues the named session of the agent when none runs, and ignores any other name", async () => {
    const { workspaceId, agentId, working, newest } = await twoSessions();
    // The delivery named the session that worked; it stopped, so the session host passes it on.
    const named = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
      sessionId: working,
    });
    expect(named).toMatchObject({ sessionId: working, resumed: true });
    expect(await newest()).toBe(working);

    // A session that is not the agent's here, and a name that is no string, are ignored.
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      ...(await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId)).find(
        (record) => record.agentId === agentId,
      )!,
      sessionId: IDLE,
      preparedAt: new Date(Date.now() + 120_000).toISOString(),
    });
    for (const sessionId of ["11111111-1111-4111-8111-111111111111", 7, null])
      expect((await joinWorkspaceRoom({ workspaceId, agentId, sessionId })).sessionId).toBe(IDLE);
  });

  it("prefers a running session, and among several the named one, then the one that worked last", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    // One session runs and another is named: the running one is continued.
    const one = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      runningSessionIds: [IDLE],
      sessionId: working,
    });
    expect(one.sessionId).toBe(IDLE);

    // Both run: the named one, whatever the core knows.
    const runningSessionIds = [IDLE, working];
    const says = (sessionId: string | null) => ({ working: () => sessionId });
    const named = await joinWorkspaceRoom(
      { workspaceId, agentId, runningSessionIds, sessionId: working },
      says(IDLE),
    );
    expect(named.sessionId).toBe(working);
    // Both run and none is named: the one the core says worked last, else the one prepared last.
    const worked = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds }, says(IDLE));
    expect(worked.sessionId).toBe(IDLE);
    const unknown = await joinWorkspaceRoom(
      { workspaceId, agentId, runningSessionIds },
      says(null),
    );
    expect(unknown.sessionId).toBe(IDLE);
  });
});

describe("a session whose worktree checked out another branch", () => {
  it("is still joined in that worktree, and no second workspace is prepared for its agent", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const [member] = await agentSessionRecords(path, workspaceId, agentId);
    const before = await memberWorkspacesOf(path, workspaceId);
    const joined = await joinWorkspaceRoom({ workspaceId, agentId, sessionId: working });
    const worktree = joined.launch.workingDirectory;
    // The agent switches branches in its own worktree, as it does to stack a second change.
    await git(worktree, "switch", "--quiet", "-c", "another-branch");

    for (const request of [
      { workspaceId, agentId, runningSessionIds: [working] },
      { workspaceId, agentId, sessionId: working },
      { workspaceId, agentId, instruction: "And on a 429 without the header?", sessionId: working },
    ]) {
      const again = await joinWorkspaceRoom(request);
      expect(again).toMatchObject({ sessionId: working, resumed: true });
      expect(again.launch.workingDirectory).toBe(worktree);
    }
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual(before);
    expect(member?.workspaceId).toBe(before[0]);
  });

  it("keeps its conversation listed and joinable when the lead's worktree switched branches", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const [lead] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
    const listed = (await listWorkspaces()).workspaces.find(
      (workspace) => workspace.workspaceId === workspaceId,
    );
    expect(listed?.branch).toBe(lead?.branch);
    const leadWorktree = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! })).launch
      .workingDirectory;
    await git(leadWorktree, "switch", "--quiet", "-c", "lead-other-branch");

    // Before, the conversation read as gone: `workspace_not_found` for every join and turn.
    expect((await listWorkspaces()).workspaces.map((workspace) => workspace.workspaceId)).toContain(
      workspaceId,
    );
    const joined = await joinWorkspaceRoom({ workspaceId, agentId, sessionId: working });
    expect(joined.sessionId).toBe(working);
  });
});

describe("what the core advertises for room.join", () => {
  it("names room.sessions in workspace.list's commands", async () => {
    expect(advertisedCoreRequestNames).toContain("room.sessions");
    const handlers = {
      listWorkspaces: () => Promise.resolve({ workspaces: [] }),
    } as unknown as CoreLinkHandlers;
    const answer = commandAnswer(handlers, "workspace.list", {});
    const listed = (await answer.run()) as { commands: string[] };
    expect(listed.commands).toContain("room.sessions");
  });
});

describe("a room.join the session host sends twice", () => {
  it("resumes the session the first one prepared, though that session never started", async () => {
    const app = await repository();
    const lead = await registerAgent({
      repositoryRoot: app.root,
      roleId: "developer",
      origin: "team",
    });
    const researcher = await registerAgent({
      repositoryRoot: app.root,
      roleId: "researcher",
      origin: "team",
    });
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const request = {
      workspaceId: started.workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    };
    // The first join prepares a member workspace and a new session, and records it. Its answer
    // is lost, or its launch fails to start: no provider process ever ran that session.
    const first = await joinWorkspaceRoom(request);
    expect(first).toMatchObject({ resumed: false });
    expect(first.launch.initialInput).toBe(request.instruction);

    // The same join again finds the record and resumes a session the provider never had. The
    // turn is not its first input any more: the launch carries no instruction.
    const second = await joinWorkspaceRoom(request);
    expect(second).toMatchObject({ sessionId: first.sessionId, resumed: true });
    expect(second.launch.arguments).toEqual(expect.arrayContaining(["--resume", first.sessionId]));
    expect(second.launch.initialInput).toBeNull();
  });
});
