// `room.join` continues the session of an agent that runs, when the session host names it
// (Lervo ADE rooms, "Several sessions of one agent"), and what a repeated join does.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { advertisedCoreRequestNames, MAXIMUM_NAMED_SESSIONS } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { claudeTranscriptPath } from "@lervo/adapter-claude";
import { HOSTED_TRANSCRIPT_BOUND_BYTES } from "@lervo/adapter-contract";
import { registerAgent } from "@lervo/agent-workforce";
import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";

import { commandAnswer } from "../src/core-link-commands.js";
import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import {
  hostedLaunchRecordsPath,
  markHostedWorkspaceRetired,
  projectWorkspaceBranches,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  agentSessionRecords,
  memberWorkspacesOf,
  roomSessionRecords,
} from "../src/hosted-launch-conversations.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import { retireHostedWorkspace } from "../src/hosted-workspace-retire.js";
import { listWorkspaces } from "../src/workspace-list-service.js";
import { runCli } from "../src/main.js";
import { startWorkspaceFromInstruction as startWorkspace } from "../src/workspace-launch-service.js";
import { joinWorkspaceRoom as joinRoom } from "../src/workspace-room.js";
import { ensureHostTerminalLauncher, hostTerminalLauncherPath } from "../src/terminal-runtime.js";
import { hostedSessionSettingsOutdated } from "../src/hosted-session-adapters.js";
import {
  hostedSessionSettingsDirectory,
  settingsFileDigest,
} from "../src/hosted-session-settings.js";
import { openWorkspace } from "../src/workspace-open-service.js";
import { worktreeOfRecord } from "../src/workspace-worktree.js";
import { providerRan } from "./provider-ran-fixture.js";
import {
  foreignWorktreeAttentionItems,
  readForeignWorktrees,
} from "../src/workspace-worktree-attention.js";

// The sessions whose providers run, by the process table a test decides. The host's own table would
// make a test wait on `ps`, which a busy machine can hold past its time limit (pli_bb93919f).
const host = vi.hoisted(() => ({ running: [] as string[] }));
vi.mock("../src/host-process-observation.js", async (original) => ({
  ...(await original<typeof import("../src/host-process-observation.js")>()),
  readHostProcessTable: async () =>
    [`${process.pid} vitest`, ...host.running.map((id) => `1 provider ${id}`)].join("\n"),
}));

const execute = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  host.running = [];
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

/** Joins as the session host does, and lets the provider run the session the join launched. */
async function joinWorkspaceRoom(
  ...arguments_: Parameters<typeof joinRoom>
): ReturnType<typeof joinRoom> {
  const joined = await joinRoom(...arguments_);
  await providerRan(joined.sessionId, joined.launch.workingDirectory);
  return joined;
}

/** Starts a conversation, and lets the provider run its lead's first session. */
async function startWorkspaceFromInstruction(
  ...arguments_: Parameters<typeof startWorkspace>
): ReturnType<typeof startWorkspace> {
  const started = await startWorkspace(...arguments_);
  await providerRan(started.sessionId, started.launch.workingDirectory);
  return started;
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
  await providerRan(IDLE, working.launch.workingDirectory);
  const newest = async () =>
    (await roomSessionRecords(path, workspaceId)).find(
      (record) => record.agentId === researcher.agentId,
    )?.sessionId;
  return { ...app, workspaceId, agentId: researcher.agentId, working: working.sessionId, newest };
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
    const nothing = { working: async () => null };
    const byRecord = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds }, nothing);
    expect(byRecord.sessionId).toBe(IDLE);

    const asked: string[][] = [];
    const room = {
      working: async (_workspaceId: string, _agentId: string, sessionIds: readonly string[]) => {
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
    const tooLong = Array.from({ length: MAXIMUM_NAMED_SESSIONS + 1 }, () => working);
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

/** How a session host names the session it claims, as its claim file is named. */
const claimDigest = (sessionId: string) => createHash("sha256").update(sessionId).digest("hex");

describe("room.join when another session host claims one of the agent's sessions", () => {
  it("answers with the claimed session, past the bound too, and starts none in its place", async () => {
    const { workspaceId, agentId, working, newest } = await twoSessions();
    const { launch } = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      runningSessionIds: [working],
    });
    const { workingDirectory } = launch;
    const transcript = claudeTranscriptPath({ sessionId: working, workingDirectory });
    await truncate(transcript, HOSTED_TRANSCRIPT_BOUND_BYTES);
    const turn = {
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
      carriesContinues: true,
    };

    const claimedSessionDigests = [claimDigest(working)];
    const joined = await joinRoom({ ...turn, claimedSessionDigests });
    expect(joined).toMatchObject({ sessionId: working, resumed: true });
    expect(joined.continues).toBeUndefined();
    expect(await newest()).toBe(working);
    expect((await stat(transcript)).size).toBe(HOSTED_TRANSCRIPT_BOUND_BYTES);

    // The session the asking session host runs itself comes first.
    const own = await joinRoom({ ...turn, claimedSessionDigests, runningSessionIds: [IDLE] });
    expect(own.sessionId).toBe(IDLE);

    // Without the claim, as from a session host that names none, it rests and rotates.
    const rotated = await joinRoom(turn, knows(working));
    expect(rotated).toMatchObject({ resumed: false, continues: working });
  });
});

/**
 * Makes `sessionId` one whose provider started from a settings file without one of today's handlers.
 * `earlier` is what its record says of that file, and `planned` what a launch now would have it say.
 */
async function startedEarlier(workspaceId: string, agentId: string, sessionId: string) {
  const recorded = async () => {
    const records = await agentSessionRecords(hostedLaunchRecordsPath(), workspaceId, agentId);
    return records.find((record) => record.sessionId === sessionId)!;
  };
  const path = resolve(hostedSessionSettingsDirectory(), `${sessionId}.json`);
  const onDisk = async () => settingsFileDigest({ content: await readFile(path, "utf8") });
  const { hooks, ...rest } = JSON.parse(await readFile(path, "utf8")) as { hooks: object };
  const { PostToolBatch: _batch, ...others } = hooks as Record<string, unknown>;
  await writeFile(path, JSON.stringify({ ...rest, hooks: others }));
  const first = await recorded();
  const handlers = first.terminalHooks!.handlers!.filter(
    (handler) => !handler.startsWith("PostToolBatch"),
  );
  const earlier = {
    settingsDigest: await onDisk(),
    terminalHooks: { ...first.terminalHooks!, handlers },
  };
  await recordHostedLaunch(hostedLaunchRecordsPath(), { ...first, ...earlier });
  const planned = async () => ({
    settingsDigest: await onDisk(),
    terminalHooks: first.terminalHooks,
  });
  return { recorded, earlier, planned };
}

describe("room.join for a session that runs on outdated settings (ADR-1076)", () => {
  it("keeps the file it started from until a join renews it, which resumes it past the bound", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const turn = {
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
      runningSessionIds: [working],
      carriesContinues: true,
    };
    const { launch } = await joinWorkspaceRoom(turn);
    const { workingDirectory } = launch;
    await truncate(
      claudeTranscriptPath({ sessionId: working, workingDirectory }),
      HOSTED_TRANSCRIPT_BOUND_BYTES,
    );
    const path = resolve(hostedSessionSettingsDirectory(), `${working}.json`);
    const written = JSON.parse(await readFile(path, "utf8")) as object;
    const started = JSON.stringify({ autoCompactWindow: 200_000, ...written });
    await writeFile(path, started);
    expect(await hostedSessionSettingsOutdated("claude", working)).toBe(true);

    // A join that only names the running session starts nothing, so the file still says the truth.
    expect((await joinRoom(turn)).sessionId).toBe(working);
    expect(await readFile(path, "utf8")).toBe(started);

    const renews = {
      renewsSessionId: working,
      runningSessionIds: [working],
      carriesContinues: true,
    };
    const renewed = await joinRoom(renews);
    expect(renewed).toMatchObject({ sessionId: working, resumed: true });
    expect(renewed.launch.initialInput ?? null).toBeNull();
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(written);
    expect(await hostedSessionSettingsOutdated("claude", working)).toBe(false);
    // Only the session host that runs the session starts it again, and nothing in its place.
    for (const refused of [
      { ...renews, runningSessionIds: [] },
      { ...renews, renewsSessionId: "11111111-1111-4111-8111-111111111111" },
    ])
      await expect(joinRoom(refused)).rejects.toMatchObject({ code: "room_resume_unavailable" });
    // A session without a file started from no settings.
    expect(await hostedSessionSettingsOutdated("claude", IDLE)).toBe(false);
  });

  it("keeps in its record what it started from until a join renews it", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const { recorded, earlier, planned } = await startedEarlier(workspaceId, agentId, working);

    // A join that only names the running session, whose provider goes on with the file it has.
    const names = { workspaceId, agentId, runningSessionIds: [working], carriesContinues: true };
    await joinRoom({ ...names, instruction: "And on a 429 without the header?" });
    expect(await recorded()).toMatchObject(earlier);

    await joinRoom({ ...names, renewsSessionId: working });
    expect(await recorded()).toMatchObject(await planned());
  });

  it("keeps it when the conversation is opened, until its process has ended", async () => {
    const { workspaceId } = await twoSessions();
    const [lead] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
    const { sessionId, agentId } = lead!;
    const { recorded, earlier, planned } = await startedEarlier(workspaceId, agentId!, sessionId);

    host.running = [sessionId];
    expect((await openWorkspace(workspaceId)).sessionId).toBe(sessionId);
    expect(await recorded()).toMatchObject(earlier);

    host.running = [];
    await openWorkspace(workspaceId);
    expect(await recorded()).toMatchObject(await planned());
  });

  it("renews one that started before a release added a hook handler (ADR-1099)", async () => {
    const { root, workspaceId, agentId, working } = await twoSessions();
    const join = { workspaceId, agentId, runningSessionIds: [working], carriesContinues: true };
    const path = resolve(hostedSessionSettingsDirectory(), `${working}.json`);
    const written = JSON.parse(await readFile(path, "utf8")) as { hooks: Record<string, unknown> };
    const { PostToolBatch: _batch, ...earlier } = written.hooks;
    const lacking = JSON.stringify({ ...written, hooks: earlier });
    await writeFile(path, lacking);
    expect(await hostedSessionSettingsOutdated("claude", working)).toBe(true);
    // A join that only names it does not hide what its provider lacks.
    await joinRoom({ ...join, instruction: "And on a 429 without the header?" });
    expect(await readFile(path, "utf8")).toBe(lacking);

    const { launch } = await joinRoom({ ...join, renewsSessionId: working });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(written);
    expect(await hostedSessionSettingsOutdated("claude", working)).toBe(false);
    // Without its worktree nobody can tell, and the opening reports that with this code.
    await git(root, "worktree", "remove", "--force", launch.workingDirectory);
    await expect(hostedSessionSettingsOutdated("claude", working)).rejects.toMatchObject({
      code: "session_worktree_unknown",
    });
  });
});

/** What the resident core knows of the agent's sessions: the one that worked last, or none. */
const knows = (sessionId: string | null) => ({ working: async () => sessionId });

describe("room.join when none of the agent's sessions runs", () => {
  it("continues the session that worked last, and the newest record when the core knows none", async () => {
    const { workspaceId, agentId, working, newest } = await twoSessions();
    // The working session stopped after ten idle minutes; the core still knows it worked last.
    const joined = await joinWorkspaceRoom(
      { workspaceId, agentId, instruction: "And on a 429 without the header?" },
      knows(working),
    );
    expect(joined).toMatchObject({ sessionId: working, resumed: true });
    expect(await newest()).toBe(working);

    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      ...(await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId)).find(
        (record) => record.agentId === agentId,
      )!,
      sessionId: IDLE,
      preparedAt: new Date(Date.now() + 120_000).toISOString(),
    });
    // A join without a turn, as the interface sends to reopen a lane, continues it too.
    expect((await joinWorkspaceRoom({ workspaceId, agentId }, knows(working))).sessionId).toBe(
      working,
    );
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      ...(await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId)).find(
        (record) => record.agentId === agentId,
      )!,
      sessionId: IDLE,
      preparedAt: new Date(Date.now() + 240_000).toISOString(),
    });
    // The core knows none of them, or names a session the agent does not have here.
    for (const room of [knows(null), knows("11111111-1111-4111-8111-111111111111"), undefined])
      expect((await joinWorkspaceRoom({ workspaceId, agentId }, room)).sessionId).toBe(IDLE);
  });

  it("continues the session that took over from the one that worked last, before its first turn", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const own = await agentSessionRecords(path, workspaceId, agentId);
    const successor = "00000000-0000-4000-8000-00000000cccc";
    await recordHostedLaunch(path, {
      ...own.find((record) => record.sessionId === working)!,
      sessionId: successor,
      continues: working,
    });
    const next = { workspaceId, agentId, instruction: "And in HTTP dates?" };
    // The idle session had a turn too, before the continued one's; the successor has none yet.
    const turns = [IDLE, working];
    const room = {
      working: async (_workspaceId: string, _agentId: string, sessionIds: readonly string[]) =>
        turns.filter((turn) => sessionIds.includes(turn)).at(-1) ?? null,
    };
    expect((await joinWorkspaceRoom(next, room)).sessionId).toBe(successor);
    // Once the idle session works after that, it is the one that worked last.
    turns.push(IDLE);
    expect((await joinWorkspaceRoom(next, room)).sessionId).toBe(IDLE);
  });

  it("prefers a session that runs over the one that worked last", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const one = await joinWorkspaceRoom(
      { workspaceId, agentId, runningSessionIds: [IDLE] },
      knows(working),
    );
    expect(one.sessionId).toBe(IDLE);
  });
});

describe("a session whose worktree checked out another branch", () => {
  it("is still joined in that worktree, and no second workspace is prepared for its agent", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const before = await memberWorkspacesOf(path, workspaceId);
    const runningSessionIds = [working];
    const joined = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds });
    const worktree = joined.launch.workingDirectory;
    // The agent switches branches in its own worktree, as it does to stack a second change.
    await git(worktree, "switch", "--quiet", "-c", "another-branch");

    const turn = "And on a 429 without the header?";
    for (const [request, room] of [
      [{ workspaceId, agentId, runningSessionIds }, undefined],
      [{ workspaceId, agentId, instruction: turn, runningSessionIds }, undefined],
      // Stopped since: the join follows what the core knows, and the record it wrote.
      [{ workspaceId, agentId, instruction: turn }, knows(working)],
      [{ workspaceId, agentId }, undefined],
    ] as const) {
      const again = await joinWorkspaceRoom(request, room);
      expect(again).toMatchObject({ sessionId: working, resumed: true });
      expect(again.launch.workingDirectory).toBe(worktree);
      expect(again.worktree).toBeUndefined();
    }
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual(before);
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
    const joined = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds: [working] });
    expect(joined.sessionId).toBe(working);
  });
});

describe("a workspaces home reached through a symbolic link", () => {
  it("still finds a worktree that switched branches, and names it in no attention item", async () => {
    const app = await repository();
    // Git lists a worktree by its real path; the home below spells the same directory otherwise.
    const actual = resolve(app.root, "..", "workspaces-actual");
    const linked = resolve(app.root, "..", "workspaces-linked");
    await mkdir(actual);
    await symlink(actual, linked);
    vi.stubEnv("LERVO_WORKSPACES_HOME", linked);
    const lead = await registerAgent({
      repositoryRoot: app.root,
      roleId: "developer",
      origin: "team",
    });
    const { workspaceId } = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const join = () => joinWorkspaceRoom({ workspaceId, agentId: lead.agentId });
    const worktree = (await join()).launch.workingDirectory;
    expect(worktree.startsWith(linked)).toBe(true);
    await git(worktree, "switch", "--quiet", "-c", "lead-other-branch");

    // Compared as written, the directory read as one the repository does not list.
    expect((await join()).launch.workingDirectory).toBe(worktree);
    expect((await listWorkspaces()).workspaces.map((workspace) => workspace.workspaceId)).toContain(
      workspaceId,
    );
    expect(await readForeignWorktrees(app.root, app.projectId)).toEqual([]);
  });
});

describe("a session the session host says runs", () => {
  it("is the answer even when its worktree cannot be found, and the answer says why", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const before = await memberWorkspacesOf(path, workspaceId);
    const runningSessionIds = [working];
    const found = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds });
    const [lead] = await roomSessionRecords(path, workspaceId);
    const leadWorktree = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! })).launch
      .workingDirectory;
    await git(leadWorktree, "worktree", "remove", "--force", found.launch.workingDirectory);

    // The process still runs, so the session host keeps it and ignores the launch.
    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
      runningSessionIds,
    });
    expect(joined).toMatchObject({ sessionId: working, resumed: true, worktree: "missing" });
    // Its launch names no directory, so nothing starts where a directory could be made meanwhile.
    expect(joined.launch.workingDirectory).not.toBe(found.launch.workingDirectory);
    await expect(stat(joined.launch.workingDirectory)).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual(before);

    // Once it runs no more, the member is prepared again, as before.
    const again = await joinWorkspaceRoom({
      workspaceId,
      agentId,
      instruction: "And on a 429 without the header?",
    });
    expect(again.sessionId).not.toBe(working);
    expect(again.resumed).toBe(false);
    expect(await memberWorkspacesOf(path, workspaceId)).toHaveLength(before.length + 1);
    // Two member workspaces are prepared, with their Git work.
  }, 30_000);

  it("is the answer when a directory the repository does not list stands at its worktree's path", async () => {
    const { root, projectId, workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    expect(await readForeignWorktrees(root, projectId)).toEqual([]);
    const before = await memberWorkspacesOf(path, workspaceId);
    const runningSessionIds = [working];
    const found = await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds });
    const [lead] = await roomSessionRecords(path, workspaceId);
    const leadWorktree = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! })).launch
      .workingDirectory;
    // Git forgets the worktree, and a directory with the member's files is still there.
    await git(leadWorktree, "worktree", "remove", "--force", found.launch.workingDirectory);
    await mkdir(found.launch.workingDirectory, { recursive: true });
    await writeFile(resolve(found.launch.workingDirectory, "notes.md"), "unsaved\n");
    const turn = { workspaceId, agentId, instruction: "And on a 429 without the header?" };

    const joined = await joinWorkspaceRoom({ ...turn, runningSessionIds });
    expect(joined).toMatchObject({ sessionId: working, resumed: true, worktree: "foreign" });
    // Its launch names no directory: should the session stop before the session host reads the
    // answer, nothing starts inside the directory that may hold the member's work.
    expect(joined.launch.workingDirectory).not.toBe(found.launch.workingDirectory);
    await expect(stat(joined.launch.workingDirectory)).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(await readFile(resolve(found.launch.workingDirectory, "notes.md"), "utf8")).toBe(
      "unsaved\n",
    );

    // Once it runs no more, nothing is prepared beside the directory, and the failure says why.
    await expect(joinWorkspaceRoom(turn)).rejects.toMatchObject({
      code: "workspace_worktree_foreign",
    });
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual(before);

    // The failure shows only where it stopped a turn; the attention report names the directory.
    const foreign = await readForeignWorktrees(root, projectId);
    expect(foreign).toEqual([{ workspaceId: before[0], path: found.launch.workingDirectory }]);
    const [item] = foreignWorktreeAttentionItems(foreign);
    expect(item).toMatchObject({
      kind: "workspace_worktree_foreign",
      itemId: `workspace_worktree_foreign_${before[0]}`,
      path: found.launch.workingDirectory,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
    });
    expect(item?.instruction).toContain("move it away");
    // A retired workspace fails nothing, so its directory is the owner's to clear and no item.
    const records = JSON.parse(await readFile(path, "utf8")) as unknown;
    await markHostedWorkspaceRetired(path, before[0]!, new Date().toISOString());
    expect(await readForeignWorktrees(root, projectId)).toEqual([]);
    await writeFile(path, JSON.stringify(records), { mode: 0o600 });
    expect(await readForeignWorktrees(root, projectId)).toEqual(foreign);
    // Moved away, it is a worktree that is gone: the member is prepared again, and no item stays.
    await rm(found.launch.workingDirectory, { recursive: true, force: true });
    expect(await readForeignWorktrees(root, projectId)).toEqual([]);
    expect((await joinWorkspaceRoom(turn)).resumed).toBe(false);
  });
});

describe("a retired conversation", () => {
  it("names neither its own directory nor a member's in the attention report", async () => {
    const { root, projectId, workspaceId, agentId, working } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const [memberWorkspace] = await memberWorkspacesOf(path, workspaceId);
    const member = (await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds: [working] }))
      .launch.workingDirectory;
    const [lead] = await roomSessionRecords(path, workspaceId);
    const leadWorktree = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! })).launch
      .workingDirectory;

    // Retiring the conversation retires its member's workspace with it, and marks both.
    await retireHostedWorkspace(workspaceId, hostedWorkspaceRetireEffects(), {
      discardChanges: true,
      leaveWaitMs: 0,
    });
    const branches = await projectWorkspaceBranches(path, projectId);
    expect(branches.has(workspaceId)).toBe(false);
    expect(branches.has(memberWorkspace!)).toBe(false);

    // A directory that outlives its worktree entry fails nothing, so it is no item.
    for (const directory of [leadWorktree, member]) {
      await mkdir(directory, { recursive: true });
      await writeFile(resolve(directory, "left-behind.md"), "notes\n");
    }
    expect(await readForeignWorktrees(root, projectId)).toEqual([]);
    // Two workspaces are prepared and both retired, each with its Git work.
  }, 30_000);
});

describe("a conversation whose worktree the repository does not list", () => {
  it("fails as gone when nothing stands at its path, and as foreign when a directory does", async () => {
    const { workspaceId, agentId, working } = await twoSessions();
    const [lead] = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
    const member = (await joinWorkspaceRoom({ workspaceId, agentId, runningSessionIds: [working] }))
      .launch.workingDirectory;
    const leadWorktree = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! })).launch
      .workingDirectory;
    await git(member, "worktree", "remove", "--force", leadWorktree);
    const join = () => joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! });

    await expect(join()).rejects.toMatchObject({ code: "workspace_not_found" });
    await mkdir(leadWorktree, { recursive: true });
    await expect(join()).rejects.toMatchObject({ code: "workspace_worktree_foreign" });
  });
});

describe("a member that reads only", () => {
  it("is not joined again as a member while it runs, though it reads only", async () => {
    const { workspaceId } = await twoSessions();
    const path = hostedLaunchRecordsPath();
    const [lead] = await roomSessionRecords(path, workspaceId);
    const repositoryRoot = (await joinWorkspaceRoom({ workspaceId, agentId: lead!.agentId! }))
      .launch.workingDirectory;
    const reader = await registerAgent({ repositoryRoot, roleId: "researcher", origin: "team" });
    const READER = "00000000-0000-4000-8000-00000000cccc";
    // A session from before members worked in their own workspaces: it reads the lead's.
    const { participants: _participants, ...base } = lead!;
    await recordHostedLaunch(path, {
      ...base,
      sessionId: READER,
      agentId: reader.agentId,
      access: "read",
    });
    const turn = { workspaceId, agentId: reader.agentId, instruction: "Check the header." };

    const running = await joinWorkspaceRoom({ ...turn, runningSessionIds: [READER] });
    expect(running).toMatchObject({ sessionId: READER, resumed: true });
    // The upgrade to a member happens at a join where that session no longer runs.
    const stopped = await joinWorkspaceRoom(turn);
    expect(stopped.sessionId).not.toBe(READER);
    expect(stopped.resumed).toBe(false);
  });
});

describe("what the core advertises for room.join", () => {
  it("names room.running in workspace.list's commands", async () => {
    expect(advertisedCoreRequestNames).toContain("room.running");
    const handlers = {
      listWorkspaces: () => Promise.resolve({ workspaces: [] }),
    } as unknown as CoreLinkHandlers;
    const answer = commandAnswer(handlers, "workspace.list", {});
    const listed = (await answer.run()) as { commands: string[] };
    expect(listed.commands).toContain("room.running");
  });
});

describe("a room.join the session host sends twice", () => {
  it("starts the session the first one prepared under its ID when no provider ever ran it", async () => {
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
    // is lost, or its launch fails to start: no provider process ever ran that session, as for
    // an agent hired a moment ago.
    const first = await joinRoom(request);
    expect(first).toMatchObject({ resumed: false });
    expect(first.launch.initialInput).toBe(request.instruction);

    // The same join again finds the record, but Claude Code keeps no transcript of it, and
    // `--resume` would end at once with "No conversation found". It starts the session under
    // the same ID, with the turn as its first input.
    const second = await joinRoom(request);
    expect(second).toMatchObject({ sessionId: first.sessionId, resumed: false });
    expect(second.launch.arguments).toEqual(
      expect.arrayContaining(["--session-id", first.sessionId]),
    );
    expect(second.launch.arguments).not.toContain("--resume");
    expect(second.launch.initialInput).toBe(request.instruction);
    // A join without a turn, as reopening the conversation does, has nothing to resume yet and
    // starts nothing.
    const { instruction: _instruction, ...reopening } = request;
    await expect(joinRoom(reopening)).rejects.toMatchObject({ code: "room_resume_unavailable" });

    // Once the provider ran it, the next join resumes it.
    await providerRan(first.sessionId, first.launch.workingDirectory);
    const third = await joinRoom(request);
    expect(third).toMatchObject({ sessionId: first.sessionId, resumed: true });
    expect(third.launch.arguments).toEqual(expect.arrayContaining(["--resume", first.sessionId]));
    expect(third.launch.initialInput).toBeNull();
  });
});

describe("the claim handler of a worktree whose session continues", () => {
  it("runs through the host launcher after an open and after a join, however the start wrote it", async () => {
    const home = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-room-home-")));
    roots.push(home);
    vi.stubEnv("HOME", home);
    const { root, workspaceId, agentId } = await twoSessions();
    const records = await roomSessionRecords(hostedLaunchRecordsPath(), workspaceId);
    const [lead, member] = await Promise.all(
      [false, true].map(async (joined) => {
        const record = records.find((one) => (one.agentId === agentId) === joined)!;
        return resolve((await worktreeOfRecord(root, record))!, ".claude/settings.local.json");
      }),
    );
    // The host launcher was not this CLI's at the start, as during an upgrade.
    const slow = "lervo terminal hook --provider claude --contract 2 --claim";
    expect(await readFile(lead!, "utf8")).toContain(slow);
    expect(await readFile(member!, "utf8")).toContain(slow);

    const store = terminalHookRuntimeStorePath();
    await mkdir(store, { recursive: true });
    await ensureHostTerminalLauncher(store);
    await openWorkspace(workspaceId);
    await joinWorkspaceRoom({ workspaceId, agentId });
    for (const settings of [lead!, member!]) {
      const text = await readFile(settings, "utf8");
      expect(text).toContain(hostTerminalLauncherPath(store));
      expect(text).not.toContain(slow);
    }
  });
});
