// `workspace.list` names every agent of a conversation, whatever order the kept launch records
// hold them in (Lervo ADE rooms, "One timeline").
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAgent } from "@lervo/agent-workforce";

import { runCli } from "../src/main.js";
import { hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";
import { listWorkspaces } from "../src/workspace-list-service.js";
import { openWorkspace, startWorkspaceFromInstruction } from "../src/workspace-launch-service.js";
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

/** A registered repository with a committed project manifest, and a stub `claude`. */
async function repository(): Promise<{ root: string; projectId: string }> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-list-room-")));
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
    // The bound of kept records dropped the lead's first record, so its reopening, the lead's
    // first kept record, follows the member's (axli, 2026-11-29).
    await openWorkspace(workspaceId);
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: { agentId?: string }[] };
    expect(file.records.map((record) => record.agentId)).toEqual([
      lead.agentId,
      researcher.agentId,
      lead.agentId,
    ]);
    await writeFile(path, JSON.stringify({ ...file, records: file.records.slice(1) }), {
      mode: 0o600,
    });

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
});
