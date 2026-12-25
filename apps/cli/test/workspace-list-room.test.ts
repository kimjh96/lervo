// `workspace.list` names every agent of a conversation, whatever order the kept launch records
// hold them in (Lervo ADE rooms, "One timeline"), and the conversations above a sub-conversation
// (ADR-0666); `room.join` reopens a member only when it has a session to resume.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAgent } from "@lervo/agent-workforce";

import { runCli } from "../src/main.js";
import {
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { memberWorkspacesOf, roomSessionRecords } from "../src/hosted-launch-conversations.js";
import { listWorkspaces, MAX_LISTED_WORKSPACES } from "../src/workspace-list-service.js";
import { startWorkspaceFromInstruction } from "../src/workspace-launch-service.js";
import { openRanWorkspace, providerRan } from "./provider-ran-fixture.js";
import { joinWorkspaceRoom } from "../src/workspace-room.js";

const execute = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, ...arguments_: string[]): Promise<void> {
  await execute("git", ["-C", root, ...arguments_]);
}

function quiet(cwd: string) {
  const stdout: string[] = [];
  return {
    stdout,
    io: {
      cwd,
      stdout: (message: string) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () => "",
    },
  };
}

/**
 * A registered repository with a committed project manifest, and a stub `claude`: on a new host,
 * or beside the repositories of the host whose `state` it is given.
 */
async function repository(host?: { state: string }): Promise<{ root: string; projectId: string }> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-list-room-")));
  roots.push(root);
  const app = resolve(root, "app");
  const state = host?.state ?? resolve(root, "state");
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

describe("a conversation's agents in workspace.list", () => {
  it("lists a member whose record comes before every kept record of its lead", async () => {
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
    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    });
    // Reopening the lead replaces its record, so the member's now comes first in the file, as
    // when the bound dropped the lead's older records (axli, 2026-11-29).
    await openRanWorkspace(workspaceId);
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: { agentId?: string }[] };
    expect(file.records.map((record) => record.agentId)).toEqual([
      researcher.agentId,
      lead.agentId,
    ]);

    expect((await listWorkspaces()).workspaces).toMatchObject([
      {
        workspaceId,
        sessionId: started.sessionId,
        participants: [lead.agentId, researcher.agentId],
        sessions: [
          { agentId: lead.agentId, sessionId: started.sessionId, access: "write" },
          { agentId: researcher.agentId, sessionId: joined.sessionId, access: "write" },
        ],
      },
    ]);
  });

  it("lists and joins an agent's newest member workspace, and retire still finds the older one", async () => {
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
    const path = hostedLaunchRecordsPath();
    // The member's first workspace, whose worktree a repair lost, as Haru's 01fbb5 (axli).
    const [leadRecord] = await roomSessionRecords(path, workspaceId);
    const { participants: _participants, ...base } = leadRecord!;
    const older = "wsp_0123456789abcdef01234567";
    await recordHostedLaunch(path, {
      ...base,
      workspaceId: older,
      sessionId: "00000000-0000-4000-8000-00000000aaaa",
      branch: "lervo/researcher-lost-0a0a0a",
      agentId: researcher.agentId,
      room: workspaceId,
    });
    // Its next mention prepares a new member workspace, and the core leaves the older record.
    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    });
    expect(joined.sessionId).not.toBe("00000000-0000-4000-8000-00000000aaaa");

    const [listed] = (await listWorkspaces()).workspaces;
    expect(listed?.sessions).toEqual([
      { agentId: lead.agentId, sessionId: started.sessionId, access: "write" },
      { agentId: researcher.agentId, sessionId: joined.sessionId, access: "write" },
    ]);
    await providerRan(joined.sessionId, joined.launch.workingDirectory);
    expect((await joinWorkspaceRoom({ workspaceId, agentId: researcher.agentId })).sessionId).toBe(
      joined.sessionId,
    );
    const member = (await roomSessionRecords(path, workspaceId)).find(
      (record) => record.agentId === researcher.agentId,
    );
    expect(member?.sessionId).toBe(joined.sessionId);
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual([older, member?.workspaceId]);
  });
});

describe("a continued session in workspace.list (ADR-0821)", () => {
  it("never lists a session another one continues, wherever the file holds its record", async () => {
    const app = await repository();
    const lead = await registerAgent({
      repositoryRoot: app.root,
      roleId: "developer",
      origin: "team",
    });
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    const own = file.records.find((record) => record.workspaceId === started.workspaceId)!;
    // Lervo 0.102.9 and earlier kept the record a rotation continues; here it comes last.
    const rotated = "00000000-0000-4000-8000-00000000cccc";
    const continuing = { ...own, sessionId: rotated, continues: own.sessionId };
    await writeFile(path, JSON.stringify({ schemaVersion: 1, records: [continuing, own] }), {
      mode: 0o600,
    });

    const [listed] = (await listWorkspaces()).workspaces;
    expect(listed).toMatchObject({
      workspaceId: started.workspaceId,
      sessionId: rotated,
      sessions: [{ agentId: lead.agentId, sessionId: rotated, access: "write" }],
    });
  });
});

describe("a sub-conversation's ancestors in workspace.list (ADR-0666)", () => {
  it("names the conversations above it, through a parent that was closed", async () => {
    const app = await repository();
    const top = await startWorkspaceFromInstruction({
      instruction: "Plan the release.",
      repository: app.projectId,
    });
    const sub = await startWorkspaceFromInstruction({
      instruction: "Fix the retry budget.",
      repository: app.projectId,
    });
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    const own = file.records.find((record) => record.workspaceId === sub.workspaceId)!;
    // The parent was itself a sub-conversation of `top`; the owner closed it, so its record stays
    // retired and its worktree is gone.
    const closed = "wsp_0123456789abcdef0b0b0b0b";
    await recordHostedLaunch(path, {
      ...own,
      workspaceId: closed,
      sessionId: "00000000-0000-4000-8000-00000000bbbb",
      branch: "lervo/closed-0b0b0b",
      parent: top.workspaceId,
      retiredAt: new Date().toISOString(),
    });
    await recordHostedLaunch(path, { ...own, parent: closed });

    const listed = (await listWorkspaces()).workspaces;
    expect(listed.map((workspace) => workspace.workspaceId).sort()).toEqual(
      [top.workspaceId, sub.workspaceId].sort(),
    );
    expect(listed.find((workspace) => workspace.workspaceId === sub.workspaceId)).toMatchObject({
      parentWorkspaceId: closed,
      ancestorWorkspaceIds: [closed, top.workspaceId],
    });
    expect(
      listed.find((workspace) => workspace.workspaceId === top.workspaceId)?.ancestorWorkspaceIds,
    ).toBeUndefined();
  });
});

describe("reopening a conversation's member without a turn", () => {
  it("refuses with room_resume_unavailable when the member has nothing to resume", async () => {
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
    const designer = await registerAgent({
      repositoryRoot: app.root,
      roleId: "designer",
      origin: "team",
    });
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const workspaceId = started.workspaceId;
    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    });
    // The member's worktree is gone, so its session has nowhere to resume.
    await git(app.root, "worktree", "remove", "--force", joined.launch.workingDirectory);
    await expect(
      joinWorkspaceRoom({ workspaceId, agentId: researcher.agentId }),
    ).rejects.toMatchObject({ code: "room_resume_unavailable" });
    // An agent that never joined has nothing to resume either.
    await expect(
      joinWorkspaceRoom({ workspaceId, agentId: designer.agentId }),
    ).rejects.toMatchObject({ code: "room_resume_unavailable" });
    // A turn that mentions the member starts it again, in a new workspace.
    const again = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Pick the retry budget up again.",
    });
    expect(again.sessionId).not.toBe(joined.sessionId);
    // An empty turn stays an invalid request.
    await expect(
      joinWorkspaceRoom({ workspaceId, agentId: designer.agentId, instruction: "" }),
    ).rejects.toMatchObject({ code: "room_request_invalid" });
  });
});

/**
 * Puts a `git` before the real one that answers `worktree list` only once it was asked
 * `projects` times, and fails after `seconds`, as it does when the projects are asked in turn.
 * The answer counts how often it was asked.
 */
async function gitAnswersTogether(
  projects: number,
  seconds: number,
): Promise<() => Promise<number>> {
  const bin = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-git-together-")));
  roots.push(bin);
  const { stdout } = await execute("/usr/bin/which", ["git"]);
  const script = `#!/bin/sh
case "$*" in *"worktree list"*)
  : > "$(mktemp "${bin}/asked-XXXXXX")"
  tries=0
  while [ "$(ls "${bin}" | grep -c '^asked-')" -lt ${projects} ]; do
    tries=$((tries + 1))
    [ "$tries" -gt ${seconds * 20} ] && exit 1
    sleep 0.05
  done
esac
exec "${stdout.trim()}" "$@"
`;
  await writeFile(resolve(bin, "git"), script, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  return async () => (await readdir(bin)).filter((name) => name.startsWith("asked-")).length;
}

describe("the time workspace.list takes (ADE performance, the start screen)", () => {
  it("lists conversations that stand where Lervo made them without Git's listing", async () => {
    const app = await repository();
    const started = await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
    });
    // More answers than are ever asked for, so every listing fails.
    await gitAnswersTogether(2, 0);

    expect((await listWorkspaces()).workspaces).toMatchObject([
      { workspaceId: started.workspaceId },
    ]);
  });

  it("asks every project at once for worktrees made under another home, in the list's order", async () => {
    const first = await repository();
    const state = process.env.LERVO_USER_STATE_DIRECTORY!;
    const second = await repository({ state });
    const instruction = "Add a health check endpoint.";
    const older = await startWorkspaceFromInstruction({ instruction, repository: first.projectId });
    const newer = await startWorkspaceFromInstruction({
      instruction,
      repository: second.projectId,
    });
    vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(state, "moved-workspaces"));
    await gitAnswersTogether(2, 3);

    expect((await listWorkspaces()).workspaces.map(({ workspaceId }) => workspaceId)).toEqual([
      newer.workspaceId,
      older.workspaceId,
    ]);
  });

  it("asks a project once, however many of its conversations stand under another home", async () => {
    const app = await repository();
    const start = (instruction: string) =>
      startWorkspaceFromInstruction({ instruction, repository: app.projectId });
    const older = await start("Add a health check endpoint.");
    const newer = await start("Fix the retry budget.");
    vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(app.root, "../moved-workspaces"));
    const asked = await gitAnswersTogether(1, 3);

    expect((await listWorkspaces()).workspaces.map(({ workspaceId }) => workspaceId)).toEqual([
      newer.workspaceId,
      older.workspaceId,
    ]);
    expect(await asked()).toBe(1);
  });

  it("answers the newest conversations up to its limit, and leaves out the oldest", async () => {
    const app = await repository();
    await startWorkspaceFromInstruction({
      instruction: "Add a health check endpoint.",
      repository: app.projectId,
    });
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    // One more conversation than the limit, a minute apart, all on the worktree that stands.
    const records = Array.from({ length: MAX_LISTED_WORKSPACES + 1 }, (_, place) => {
      const digits = place.toString(16).padStart(12, "0");
      return {
        ...file.records[0]!,
        workspaceId: `wsp_${digits.padStart(24, "0")}`,
        sessionId: `00000000-0000-4000-8000-${digits}`,
        preparedAt: new Date(Date.UTC(2026, 11, 1, 0, place)).toISOString(),
      };
    });
    await writeFile(path, JSON.stringify({ schemaVersion: 1, records }), { mode: 0o600 });

    expect((await listWorkspaces()).workspaces.map(({ workspaceId }) => workspaceId)).toEqual(
      records
        .slice(1)
        .reverse()
        .map(({ workspaceId }) => workspaceId),
    );
  });
});
