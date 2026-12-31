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
  appendFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { claudeTranscriptPath } from "@lervo/adapter-claude";
import { HOSTED_TRANSCRIPT_BOUND_BYTES } from "@lervo/adapter-contract";
import { addAgentInstruction, registerAgent } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";

import { runCli, runWithCheckoutLervoShared } from "../src/main.js";
import { runCoreLinkWorkspaceCommand } from "../src/core-link-workspace-commands.js";
import { listRepositories, listWorkspaces } from "../src/workspace-list-service.js";
import {
  locateWorkspaceSession,
  startWorkspaceFromInstruction,
} from "../src/workspace-launch-service.js";
import { CONTEXT_CARRIED, CONTEXT_NOT_CARRIED } from "../src/hosted-context-carry.js";
import { planSessionLaunch } from "../src/hosted-session-rotation.js";
import { openWorkspace } from "../src/workspace-open-service.js";
import { openRanWorkspace, providerRan, providerRanWorkspace } from "./provider-ran-fixture.js";
import { joinWorkspaceRoom, routeRoomTurn } from "../src/workspace-room.js";
import { pendingStart, pendingStartsPath } from "../src/room-starts.js";
import { startAgentConversation as startConversation } from "../src/workspace-agent-start.js";
import { roomSections } from "../src/room-context.js";
import {
  hostedLaunchRecordsPath,
  recordHostedLaunch,
  markHostedWorkspaceRetired,
  readHostedLaunchRecords,
} from "../src/hosted-launch-records.js";
import { roomSessionRecords } from "../src/hosted-launch-conversations.js";
import { turnOffHostUpkeep } from "./host-upkeep-fixture.js";

// pli_197509d0: before a transcript leaves, the core reads this host's process table and keeps the
// transcript when that takes over 10 seconds, as `ps` did once on a busy machine. The table here
// lists this process alone; hosted-session-rotation.test.ts tests one that cannot be read.
vi.mock("../src/host-process-observation.js", async (original) => ({
  ...(await original<typeof import("../src/host-process-observation.js")>()),
  readHostProcessTable: async () => `${process.pid} vitest\n`,
}));

/** The room text a start shows when all of it fits. */
const roomText = async (...input: Parameters<typeof roomSections>) =>
  (await roomSections(...input))?.map((section) => section.text).join("\n\n") ?? null;

const execute = promisify(execFile);

/** Starts a conversation whose work is given without a record; `workspace-start-work` tests that. */
const startAgentConversation = (
  options: Omit<Parameters<typeof startConversation>[0], "doneWhen" | "from">,
  environment: NodeJS.ProcessEnv,
) =>
  startConversation(
    { ...options, doneWhen: "It is done.", from: "none" },
    environment,
    new Date(),
    async () => async () => "",
  );
const roots: string[] = [];
const instruction = "Add a health check endpoint\nReturn 200 with the build version.";

async function git(root: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_]);
  return stdout.trim();
}

function io(cwd: string, stdin = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      cwd,
      stdout: (message: string) => stdout.push(message),
      stderr: (message: string) => stderr.push(message),
      stdin: async () => stdin,
    },
  };
}

/** A registered Lervo repository whose project manifest is committed unless `uncommitted`. */
async function fixture(options: { uncommitted?: boolean; noCommit?: boolean } = {}) {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-workspace-start-")));
  roots.push(root);
  const repository = resolve(root, "app");
  const state = resolve(root, "state");
  const bin = resolve(root, "bin");
  await mkdir(repository);
  await mkdir(bin);
  await writeFile(resolve(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(root, "workspaces"));
  // The user's own Claude settings must not decide which hooks a hosted launch adds here.
  vi.stubEnv("CLAUDE_CONFIG_DIR", resolve(root, "claude"));
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  await turnOffHostUpkeep();
  await git(repository, "init", "--initial-branch", "main");
  await git(repository, "config", "user.email", "lervo-test@example.invalid");
  await git(repository, "config", "user.name", "Lervo Test");
  await writeFile(resolve(repository, "README.md"), "app\n");
  expect(await runCli(["init", "--root", repository, "--name", "app"], io(root).io)).toBe(0);
  if (!options.uncommitted) await git(repository, "add", "-A");
  else await git(repository, "add", "README.md");
  if (!options.noCommit) await git(repository, "commit", "-m", "base");
  const registered = io(root);
  expect(
    await runCli(
      [
        "repository",
        "register",
        "--root",
        repository,
        "--registry",
        resolve(state, "repositories.json"),
        "--write",
        "--json",
      ],
      registered.io,
    ),
  ).toBe(0);
  const { registration } = JSON.parse(registered.stdout.join("")) as {
    registration: { projectId: string };
  };
  return {
    root,
    repository,
    state,
    claude: resolve(bin, "claude"),
    projectId: registration.projectId,
  };
}

/** Selects event schema 10 in a local-only repository, as `lervo upgrade` would. */
async function activateSchema10(cwd: string, repository: string): Promise<void> {
  const observed = io(cwd);
  expect(await runCli(["event-contract", "evidence", "--root", repository], observed.io)).toBe(0);
  const evidence = observed.stdout.join("");
  const activate = [
    "event-contract",
    "activate",
    "--stdin",
    "--schema-version",
    "10",
    "--root",
    repository,
  ];
  const planned = io(cwd, evidence);
  expect(await runCli([...activate, "--json"], planned.io), planned.stderr.join("")).toBe(0);
  const { planId } = JSON.parse(planned.stdout.join("")) as { planId: string };
  const applied = io(cwd, evidence);
  expect(
    await runCli([...activate, "--apply", planId, "--json"], applied.io),
    applied.stderr.join(""),
  ).toBe(0);
}

async function eventTypes(repository: string): Promise<string[]> {
  const storage = await openProjectStorage(repository);
  try {
    return storage.events.list().map((event) => event.type);
  } finally {
    await storage.close();
  }
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("lervo workspace start and open", () => {
  it("creates the worktree, branch, and workstream, and returns the hosted launch", async () => {
    const app = await fixture();
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
      started.stdout.join("") + started.stderr.join(""),
    ).toBe(0);
    const result = JSON.parse(started.stdout.join("")) as {
      workspaceId: string;
      workstreamId: string;
      branch: string;
      sessionId: string;
      launch: {
        program: string;
        arguments: string[];
        workingDirectory: string;
        initialInput: string;
      };
    };
    expect(result.branch).toMatch(/^lervo\/add-a-health-check-endpoint-[a-f0-9]{6}$/u);
    expect(result.launch.program).toBe(app.claude);
    expect(result.launch.arguments).toEqual(
      expect.arrayContaining(["--session-id", result.sessionId]),
    );
    expect(result.launch.initialInput).toBe(instruction);
    const worktree = result.launch.workingDirectory;
    // Workspaces live apart from the project, never in a folder beside it.
    expect(worktree).toBe(
      resolve(app.root, "workspaces", "app", result.branch.slice("lervo/".length)),
    );
    expect(await git(worktree, "branch", "--show-current")).toBe(result.branch);
    const current = JSON.parse(
      await readFile(resolve(worktree, ".lervo/state/workstreams/current.json"), "utf8"),
    ) as { workstreamId: string; title: string };
    expect(current).toMatchObject({
      workstreamId: result.workstreamId,
      title: "Add a health check endpoint",
    });
    const records = await readFile(resolve(app.state, "hosted-launches.json"), "utf8");
    expect(records).toContain(result.sessionId);
    expect(records).not.toContain("build version");
    expect(records).not.toContain(app.root);

    // Without a profile, the display name is the manifest's name and there is no mark.
    expect((await listRepositories()).repositories).toEqual([
      {
        projectId: app.projectId,
        name: "app",
        displayName: "app",
        mark: null,
        root: app.repository,
        // The project keeps its knowledge in the repository, so this host is not missing it.
        knowledgeEmptyHost: false,
      },
    ]);
    expect((await listWorkspaces()).workspaces).toEqual([
      expect.objectContaining({
        workspaceId: result.workspaceId,
        repositoryName: "app",
        branch: result.branch,
        title: "Add a health check endpoint",
        conversationModes: ["native", "cli"],
        sessionId: result.sessionId,
      }),
    ]);

    const opened = io(app.root);
    await providerRanWorkspace(result.workspaceId);
    expect(
      await runCli(
        ["workspace", "open", "--workspace", result.workspaceId, "--mode", "cli", "--json"],
        opened.io,
      ),
    ).toBe(0);
    const reopened = JSON.parse(opened.stdout.join("")) as {
      resumed: boolean;
      launch: { arguments: string[]; workingDirectory: string; mode: string };
    };
    expect(reopened).toMatchObject({
      resumed: true,
      launch: {
        arguments: [
          "--resume",
          result.sessionId,
          "--settings",
          resolve(app.state, "hosted-settings", `${result.sessionId}.json`),
        ],
        workingDirectory: worktree,
        mode: "cli",
      },
    });
  });

  it("opens a conversation whose session never ran under its ID, waiting for the first message", async () => {
    const app = await fixture();
    const started = await startWorkspaceFromInstruction({
      instruction: "Fix the login form",
      repository: app.projectId,
    });
    // No provider ran the prepared session, as when the session host failed before it started:
    // there is nothing to resume, and no first turn waits to start it, so opening starts it under
    // its ID with no input, and the owner's next message is its first.
    const opened = await openWorkspace(started.workspaceId);
    expect(opened).toMatchObject({ resumed: false, sessionId: started.sessionId });
    expect(opened.launch.arguments).toEqual(
      expect.arrayContaining(["--session-id", started.sessionId]),
    );
    expect(opened.launch.arguments).not.toContain("--resume");
    expect(opened.launch.initialInput).toBeNull();
    // Once the provider ran it, opening resumes the same session.
    const reopened = await openRanWorkspace(started.workspaceId);
    expect(reopened).toMatchObject({ resumed: true, sessionId: started.sessionId });
    expect(reopened.launch.arguments).toEqual(expect.arrayContaining(["--resume"]));
  });

  it("opens a session whose transcript reached the bound under a new ID that continues it (ADR-0821)", async () => {
    const app = await fixture();
    const started = await startWorkspaceFromInstruction({
      instruction: "Fix the login form",
      repository: app.projectId,
    });
    await providerRanWorkspace(started.workspaceId);
    const { workingDirectory } = await locateWorkspaceSession(started.workspaceId);
    const old = { sessionId: started.sessionId, workingDirectory };
    await truncate(claudeTranscriptPath(old), HOSTED_TRANSCRIPT_BOUND_BYTES);

    // A session host that does not say it carries the conversation resumes the session as before.
    expect(await openWorkspace(started.workspaceId)).toMatchObject({
      resumed: true,
      sessionId: started.sessionId,
    });
    // The resting session's next launch starts a new session with no input, which continues it.
    const rotated = await openWorkspace(started.workspaceId, undefined, true);
    expect(rotated).toMatchObject({ resumed: false, continues: started.sessionId });
    expect(rotated.sessionId).not.toBe(started.sessionId);
    expect(rotated.launch.arguments).toEqual(
      expect.arrayContaining(["--session-id", rotated.sessionId]),
    );
    expect(rotated.launch.initialInput).toBeNull();
    const newest = async () => (await locateWorkspaceSession(started.workspaceId)).previous;
    expect(await newest()).toMatchObject({
      sessionId: rotated.sessionId,
      continues: started.sessionId,
    });
    // Until the new session has run, its launch names the old one again, since a session host may
    // have refused the first, and the old transcript stays.
    expect(await openWorkspace(started.workspaceId, undefined, true)).toMatchObject({
      sessionId: rotated.sessionId,
      continues: started.sessionId,
    });
    expect((await openWorkspace(started.workspaceId)).continues).toBeUndefined();
    expect(await stat(claudeTranscriptPath(old))).toBeDefined();

    // Once it ran and rested, the next launch resumes it and removes what it continued.
    const resumed = await openRanWorkspace(started.workspaceId);
    expect(resumed).toMatchObject({ resumed: true, sessionId: rotated.sessionId });
    expect(resumed.continues).toBeUndefined();
    await expect(stat(claudeTranscriptPath(old))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await newest()).continues).toBeUndefined();
    const journal = await readFile(resolve(app.state, "hosted-transcript-removals.jsonl"), "utf8");
    expect(
      journal
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown),
    ).toMatchObject(
      ["started", "removed"].map((step) => ({
        step,
        workspaceId: started.workspaceId,
        sessionId: started.sessionId,
        continuedBy: rotated.sessionId,
      })),
    );
  });

  it("resumes a session another session host claims instead of rotating it (pli_fe17f1dc)", async () => {
    const app = await fixture();
    const started = await startWorkspaceFromInstruction({
      instruction: "Fix the login form",
      repository: app.projectId,
    });
    await providerRanWorkspace(started.workspaceId);
    const { workingDirectory } = await locateWorkspaceSession(started.workspaceId);
    const transcript = claudeTranscriptPath({ sessionId: started.sessionId, workingDirectory });
    await truncate(transcript, HOSTED_TRANSCRIPT_BOUND_BYTES);
    const claimed = [createHash("sha256").update(started.sessionId).digest("hex")];

    // The session host then refuses the launch, since the other one runs the session.
    const opened = await openWorkspace(started.workspaceId, undefined, true, claimed);
    expect(opened).toMatchObject({ resumed: true, sessionId: started.sessionId });
    expect(opened.continues).toBeUndefined();
    expect((await stat(transcript)).size).toBe(HOSTED_TRANSCRIPT_BOUND_BYTES);
    // Once no other session host claims it, it rests and rotates.
    expect(
      await openWorkspace(started.workspaceId, undefined, true, ["0".repeat(64)]),
    ).toMatchObject({ resumed: false, continues: started.sessionId });
  });

  it("rotates past an ID the provider already holds and keeps both transcripts (pli_4e58c4bb)", async () => {
    const app = await fixture();
    const started = await startWorkspaceFromInstruction({
      instruction: "Fix the login form",
      repository: app.projectId,
    });
    await providerRanWorkspace(started.workspaceId);
    const { workingDirectory, adapter, repositoryRoot, previous } = await locateWorkspaceSession(
      started.workspaceId,
    );
    const old = claudeTranscriptPath({ sessionId: started.sessionId, workingDirectory });
    await truncate(old, HOSTED_TRANSCRIPT_BOUND_BYTES);
    // An earlier session of the same place left a transcript under the ID the rotation derives.
    const derived = await planSessionLaunch({
      adapter,
      session: {
        sessionId: started.sessionId,
        workingDirectory,
        continues: undefined,
        workspaceId: started.workspaceId,
        agentId: previous.agentId,
      },
      mode: "native",
      runs: () => false,
      processNames: async () => false,
      carried: true,
      repositoryRoot,
      noteRemoval: async () => undefined,
    });
    const earlier = claudeTranscriptPath({ sessionId: derived.sessionId, workingDirectory });
    await writeFile(earlier, "earlier\n");

    const rotated = await openWorkspace(started.workspaceId, undefined, true);
    expect(rotated).toMatchObject({ resumed: false, continues: started.sessionId });
    expect(rotated.sessionId).not.toBe(derived.sessionId);
    // It has not run, so the next launch starts it again and both transcripts stay.
    expect(await openWorkspace(started.workspaceId, undefined, true)).toMatchObject({
      resumed: false,
      sessionId: rotated.sessionId,
    });
    expect((await stat(old)).size).toBe(HOSTED_TRANSCRIPT_BOUND_BYTES);
    expect(await readFile(earlier, "utf8")).toBe("earlier\n");
  });

  it("opens one new session when two launches rotate a resting session at once (ADR-0821)", async () => {
    const app = await fixture();
    const started = await startWorkspaceFromInstruction({
      instruction: "Fix the login form",
      repository: app.projectId,
    });
    await providerRanWorkspace(started.workspaceId);
    const { workingDirectory } = await locateWorkspaceSession(started.workspaceId);
    await truncate(
      claudeTranscriptPath({ sessionId: started.sessionId, workingDirectory }),
      HOSTED_TRANSCRIPT_BOUND_BYTES,
    );

    const [first, second] = await Promise.all([
      openWorkspace(started.workspaceId, undefined, true),
      openWorkspace(started.workspaceId, undefined, true),
    ]);
    expect(first).toMatchObject({ resumed: false, continues: started.sessionId });
    expect(second).toMatchObject({ sessionId: first.sessionId, continues: started.sessionId });
    expect((await locateWorkspaceSession(started.workspaceId)).previous).toMatchObject({
      sessionId: first.sessionId,
      continues: started.sessionId,
    });
  });

  it("keeps a reopened conversation's place in the list", async () => {
    const app = await fixture();
    const start = async (text: string) => {
      const started = io(app.root, text);
      expect(
        await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
        started.stdout.join("") + started.stderr.join(""),
      ).toBe(0);
      return (JSON.parse(started.stdout.join("")) as { workspaceId: string }).workspaceId;
    };
    const first = await start("Fix the login form");
    const second = await start("Tidy the footer");
    const order = async () => (await listWorkspaces()).workspaces.map((item) => item.workspaceId);
    expect(await order()).toEqual([second, first]);
    const firstRecords = async () =>
      (
        JSON.parse(await readFile(resolve(app.state, "hosted-launches.json"), "utf8")) as {
          records: { workspaceId: string; preparedAt: string; listedAt?: string }[];
        }
      ).records.filter((record) => record.workspaceId === first);
    const [started] = await firstRecords();
    // Opening the older conversation resumes its session, which is no activity.
    await openRanWorkspace(first);
    expect(await order()).toEqual([second, first]);
    // One record per session (ADR-0678): the resumed launch replaces the first one and keeps
    // its place in the list.
    const reopened = await firstRecords();
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.listedAt).toBe(started?.preparedAt);
    expect(reopened[0]!.preparedAt > started!.preparedAt).toBe(true);
  });

  it("lists the owner's title over the agent's, and a pinned conversation first", async () => {
    const app = await fixture();
    const start = async (text: string) => {
      const started = io(app.root, text);
      expect(
        await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
      ).toBe(0);
      return (JSON.parse(started.stdout.join("")) as { workspaceId: string }).workspaceId;
    };
    const first = await start("Fix the login form");
    const second = await start("Tidy the footer");
    await runCoreLinkWorkspaceCommand("workspace.rename", first, { title: "Login release" });
    await runCoreLinkWorkspaceCommand("workspace.pin", first, { pinned: true });
    // The agent updates its workstream title; the owner's title stays.
    const { launch } = await openRanWorkspace(first);
    const current = resolve(launch.workingDirectory, ".lervo/state/workstreams/current.json");
    const workstream = JSON.parse(await readFile(current, "utf8")) as Record<string, unknown>;
    await writeFile(current, JSON.stringify({ ...workstream, title: "Agent's own title" }));
    const listed = (await listWorkspaces()).workspaces;
    expect(
      listed.map((item) => [item.workspaceId, item.title, item.pinnedAt !== undefined]),
    ).toEqual([
      [first, "Login release", true],
      [second, "Tidy the footer", false],
    ]);
    // Unpinned, the older conversation returns to its place by activity.
    await runCoreLinkWorkspaceCommand("workspace.pin", first, { pinned: false });
    expect((await listWorkspaces()).workspaces.map((item) => item.workspaceId)).toEqual([
      second,
      first,
    ]);
  });

  it("refuses a repository with no commit yet under its own code", async () => {
    const app = await fixture({ noCommit: true });
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as { error: { code: string } };
    expect(failure.error.code).toBe("repository_has_no_commit");
  });

  it.each([
    [["start", "--repository", "prj_x", "--bogus"]],
    [["start", "--repository"]],
    [["start", "--repository", "prj_x", "--started-by", "agt_x", "--done-when", "x".repeat(241)]],
    [["start", "--repository", "prj_x", "--from", "none"]],
    [["start", "--repository", "prj_x", "--started-by", "agt_x", "--from", "pli_1"]],
    [["open", "--workspace", "wsp_x", "--bogus"]],
  ])("answers the refusal of %j with --json as one JSON error (pli_2c43deb9)", async (args) => {
    const session = io(tmpdir(), instruction);
    expect(await runCli(["workspace", ...args, "--json"], session.io)).toBe(1);
    expect(session.stderr.join("")).toBe("");
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({
      status: "failed",
      error: { code: "launch_intent_invalid", message: expect.any(String) },
    });
  });

  it.each([
    [["start", "--repository", "prj_x", "--bogus"], "Unknown option '--bogus'"],
    [["open", "--workspace"], "--workspace"],
  ])(
    "refuses the command line %j as text with the launch usage (pli_b8a1cd3b)",
    async (args, said) => {
      const session = io(tmpdir(), instruction);
      expect(await runCli(["workspace", ...args], session.io)).toBe(1);
      expect(session.stdout.join("")).toBe("");
      const text = session.stderr.join("");
      expect(text).toContain(said);
      expect(text).toContain("lervo workspace start --repository <project-id>");
    },
  );

  it("refuses a missing --repository as text with its code, then the usage (ADR-1032)", async () => {
    const session = io(tmpdir(), instruction);
    expect(await runCli(["workspace", "start"], session.io)).toBe(1);
    // pli_d5ca9411: plain text leads with the fixed code, as JSON output carries it.
    expect(session.stderr.join("")).toMatch(
      /^launch_intent_invalid: --repository is required\.\n {2}lervo workspace start --repository /u,
    );
  });

  it("starts a conversation in a project whose .lervo/ the owner never committed, committing nothing of theirs (pli_9e6e6b8f)", async () => {
    // A folder added as it is: Lervo initialized it but commits none of its files.
    const app = await fixture({ uncommitted: true });
    const owned = await git(app.repository, "status", "--porcelain");
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
      started.stdout.join("") + started.stderr.join(""),
    ).toBe(0);
    const result = JSON.parse(started.stdout.join("")) as {
      workstreamId: string;
      launch: { workingDirectory: string };
    };
    const worktree = result.launch.workingDirectory;
    // The worktree carries the project's .lervo/ as a commit of it would, in a folder that
    // ignores itself, so it shows no change.
    expect(await readFile(resolve(worktree, ".lervo/project.yaml"), "utf8")).toBe(
      await readFile(resolve(app.repository, ".lervo/project.yaml"), "utf8"),
    );
    expect(await git(worktree, "status", "--porcelain", "--untracked-files=all")).toBe("");
    // Only what a commit would carry: the main checkout's own store stays there.
    await expect(stat(resolve(app.repository, ".lervo/data/events.sqlite"))).resolves.toBeTruthy();
    await expect(stat(resolve(worktree, ".lervo/data/events.sqlite"))).rejects.toThrow();
    // Every command an agent runs in its worktree finds the project, as in a committed one.
    for (const command of [
      ["agent", "list"],
      ["assignment", "list"],
      ["knowledge", "lint"],
      ["role", "list"],
      ["workstream", "current", "--context"],
    ]) {
      const ran = io(worktree);
      expect(await runCli(command, ran.io), `${command.join(" ")}: ${ran.stderr.join("")}`).toBe(0);
    }
    expect(await git(worktree, "status", "--porcelain", "--untracked-files=all")).toBe("");
    const current = JSON.parse(
      await readFile(resolve(worktree, ".lervo/state/workstreams/current.json"), "utf8"),
    ) as { workstreamId: string };
    expect(current.workstreamId).toBe(result.workstreamId);
    // The owner's files stay as they were: untracked, with only the base commit.
    expect(await git(app.repository, "status", "--porcelain")).toBe(owned);
    expect(await git(app.repository, "rev-list", "--count", "HEAD")).toBe("1");
    // Its evidence went to the registered repository, not the worktree.
    expect(await eventTypes(app.repository)).toContain("workstream.snapshot.recorded");
  });

  it("keeps a worktree's copy of an uncommitted .lervo/ and its main checkout one source around each command (pli_9e6e6b8f)", async () => {
    const app = await fixture({ uncommitted: true });
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
      started.stderr.join(""),
    ).toBe(0);
    const worktree = (
      JSON.parse(started.stdout.join("")) as { launch: { workingDirectory: string } }
    ).launch.workingDirectory;
    const inMain = (path: string) => resolve(app.repository, ".lervo", path);
    const inWorktree = (path: string) => resolve(worktree, ".lervo", path);
    const previous = (path: string) => inMain(`state/checkout-lervo/previous/${path}`);
    const warned: string[] = [];
    const around = (run: () => Promise<void> = async () => undefined) =>
      runWithCheckoutLervoShared(
        worktree,
        (line) => warned.push(line),
        async () => {
          await run();
          return 0;
        },
      );

    // A file the project gains after the start reaches the worktree before its next command reads.
    await mkdir(inMain("notes"), { recursive: true });
    await writeFile(inMain("notes/later.md"), "later\n");
    let seen = "";
    await around(async () => {
      seen = await readFile(inWorktree("notes/later.md"), "utf8");
    });
    expect(seen).toBe("later\n");

    // What a command writes in the worktree reaches the main checkout after it, and the bytes it
    // replaced are kept there.
    await around(async () => {
      await writeFile(inWorktree("notes/later.md"), "changed\n");
      await writeFile(inWorktree("notes/new.md"), "new\n");
    });
    expect(await readFile(inMain("notes/later.md"), "utf8")).toBe("changed\n");
    expect(await readFile(inMain("notes/new.md"), "utf8")).toBe("new\n");
    expect(await readFile(previous("notes/later.md"), "utf8")).toBe("later\n");
    expect(warned.join("")).toContain("Lervo shared 2 .lervo/ file(s) from this worktree");

    // A removal travels the same way, either direction.
    await around(async () => unlink(inWorktree("notes/new.md")));
    await expect(stat(inMain("notes/new.md"))).rejects.toThrow();
    expect(await readFile(previous("notes/new.md"), "utf8")).toBe("new\n");
    await unlink(inMain("notes/later.md"));
    await around();
    await expect(stat(inWorktree("notes/later.md"))).rejects.toThrow();

    // A file both sides changed is reported and neither side is written until one matches.
    await writeFile(inMain("notes/both.md"), "base\n");
    await around();
    await writeFile(inMain("notes/both.md"), "main\n");
    warned.length = 0;
    // Written between two syncs, as a turn's edit and the owner's are.
    await writeFile(inWorktree("notes/both.md"), "worktree\n");
    await around();
    expect(warned.join("")).toContain(
      "checkout_lervo_conflict: Lervo could not share .lervo/notes/both.md",
    );
    expect(await readFile(inMain("notes/both.md"), "utf8")).toBe("main\n");
    expect(await readFile(inWorktree("notes/both.md"), "utf8")).toBe("worktree\n");
    // The conflict holds at every later sync; neither side overwrites the other.
    await around();
    expect(await readFile(inMain("notes/both.md"), "utf8")).toBe("main\n");
    expect(await readFile(inWorktree("notes/both.md"), "utf8")).toBe("worktree\n");
    await writeFile(inWorktree("notes/both.md"), "main\n");
    warned.length = 0;
    await around();
    expect(warned).toEqual([]);
    await writeFile(inMain("notes/both.md"), "after\n");
    await around();
    expect(await readFile(inWorktree("notes/both.md"), "utf8")).toBe("after\n");

    // What the main checkout ignores stays in each checkout, such as the worktree's own state.
    await around(async () => writeFile(inWorktree("state/worktree-only.json"), "{}\n"));
    await expect(stat(inMain("state/worktree-only.json"))).rejects.toThrow();
    await writeFile(resolve(app.repository, ".git/info/exclude"), "*.log\n");
    await around(async () => writeFile(inWorktree("notes/scratch.log"), "log\n"));
    await expect(stat(inMain("notes/scratch.log"))).rejects.toThrow();

    // A file Lervo cannot share fails the sync with its code, is kept until reported, and the
    // command still runs.
    await symlink(inWorktree("project.yaml"), inWorktree("notes/link.md"));
    warned.length = 0;
    let ran = false;
    await around(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(warned.join("")).toContain("checkout_lervo_sync_failed: Lervo could not share");
    await unlink(inWorktree("notes/link.md"));
    warned.length = 0;
    await around();
    expect(warned.join("")).toContain("It shared it again now.");
    warned.length = 0;
    await around();
    expect(warned).toEqual([]);

    // The worktree still shows nothing of Lervo's as a change.
    expect(await git(worktree, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("refuses to start in a project whose Git ignores its manifest, and leaves no worktree (pli_9e6e6b8f)", async () => {
    const app = await fixture({ uncommitted: true });
    await writeFile(resolve(app.repository, ".git/info/exclude"), ".lervo/project.yaml\n");
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as {
      error: { cause: string; stage: string; rolledBack: boolean };
    };
    expect(failure.error).toMatchObject({
      cause: "workspace_project_manifest_ignored",
      stage: "workspace",
      rolledBack: true,
    });
    expect(await git(app.repository, "branch", "--list", "lervo/*")).toBe("");
    expect((await git(app.repository, "worktree", "list")).split("\n")).toHaveLength(1);
  });

  it("removes the worktree and branch when the workstream stage fails", async () => {
    const app = await fixture();
    // A committed workstream that is still active refuses a new start in every checkout of it.
    const stale = resolve(app.repository, ".lervo/state/workstreams/current.json");
    await mkdir(resolve(stale, ".."), { recursive: true });
    await writeFile(stale, "{}\n");
    await git(app.repository, "add", "--force", stale);
    await git(app.repository, "commit", "-m", "stale workstream");
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as {
      error: { code: string; stage: string; rolledBack: boolean };
    };
    expect(failure.error).toMatchObject({
      code: "workspace_start_failed",
      stage: "workstream",
      rolledBack: true,
    });
    expect(await git(app.repository, "branch", "--list", "lervo/*")).toBe("");
    expect((await git(app.repository, "worktree", "list")).split("\n")).toHaveLength(1);
  });

  it("refuses a home whose folder for the repository is a checkout, without changing anything", async () => {
    const app = await fixture();
    // The home itself is no repository, but <home>/app is the project's own checkout.
    vi.stubEnv("LERVO_WORKSPACES_HOME", app.root);
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as { error: { code: string } };
    expect(failure.error.code).toBe("workspace_home_invalid");
    expect(await git(app.repository, "branch", "--list", "lervo/*")).toBe("");
  });

  it("refuses an invalid LERVO_WORKSPACES_HOME without changing anything", async () => {
    const app = await fixture();
    vi.stubEnv("LERVO_WORKSPACES_HOME", "relative/workspaces");
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as { error: { code: string } };
    expect(failure.error.code).toBe("workspace_home_invalid");
    expect(await git(app.repository, "branch", "--list", "lervo/*")).toBe("");
  });

  it("refuses a workspaces home inside a repository without changing anything", async () => {
    const app = await fixture();
    vi.stubEnv("LERVO_WORKSPACES_HOME", resolve(app.repository, "workspaces"));
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    const failure = JSON.parse(started.stdout.join("")) as { error: { code: string } };
    expect(failure.error.code).toBe("workspace_home_invalid");
    expect(await git(app.repository, "branch", "--list", "lervo/*")).toBe("");
    expect((await git(app.repository, "worktree", "list")).split("\n")).toHaveLength(1);
  });

  it("reports a missing provider CLI without changing anything", async () => {
    const app = await fixture();
    vi.stubEnv("PATH", "/nonexistent");
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(1);
    expect(JSON.parse(started.stdout.join(""))).toMatchObject({
      error: { code: "provider_cli_unavailable" },
    });
    vi.stubEnv("PATH", process.env.PATH ?? "");
  });

  it("adds Lervo's session hooks without recording events below schema 10", async () => {
    const app = await fixture();
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
    ).toBe(0);
    const result = JSON.parse(started.stdout.join("")) as {
      sessionId: string;
      hostedEvents: string;
      launch: { arguments: string[] };
    };
    const settings = resolve(app.state, "hosted-settings", `${result.sessionId}.json`);
    expect(result.launch.arguments).toEqual(expect.arrayContaining(["--settings", settings]));
    expect((await stat(settings)).mode & 0o777).toBe(0o600);
    const hooks = JSON.parse(await readFile(settings, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    // The fixture commits no project hooks, so Lervo's terminal hooks join for every event, and so
    // does each of its other handlers (ADR-1099).
    expect(Object.keys(hooks.hooks)).toEqual([
      "SessionStart",
      "SessionEnd",
      "PreCompact",
      "UserPromptSubmit",
      "Stop",
      "PreToolUse",
      "PostToolBatch",
    ]);
    expect(hooks.hooks.PostToolBatch?.[0]?.hooks[0]?.command).toMatch(
      /^LERVO_HOOK_SESSION_WORKTREE='.*' (?:lervo terminal hook|node '.*\/launcher\.mjs') --provider claude --contract 2 --every-reply$/u,
    );
    // The host launcher runs where the install has one, and the CLI's hook where it has none.
    expect(hooks.hooks.UserPromptSubmit?.[0]?.hooks[0]?.command).toMatch(
      /^(?:lervo terminal hook|node '.*\/launcher\.mjs') --provider claude --contract 2$/u,
    );
    expect(hooks.hooks.SessionStart?.[0]?.hooks[0]?.command).toBe(
      "lervo workspace hook --provider claude",
    );
    expect(result.hostedEvents).toBe("inactive");
    expect(await eventTypes(app.repository)).not.toContain("terminal.session.launch_prepared");
  });

  it("records a hosted session's launch, start, and end at schema 10", async () => {
    const app = await fixture();
    await activateSchema10(app.root, app.repository);
    const started = io(app.root, instruction);
    expect(
      await runCli(["workspace", "start", "--repository", app.projectId, "--json"], started.io),
      started.stderr.join(""),
    ).toBe(0);
    const result = JSON.parse(started.stdout.join("")) as {
      sessionId: string;
      hostedEvents: string;
    };
    expect(result.hostedEvents).toBe("recorded");
    for (const input of [
      { session_id: result.sessionId, hook_event_name: "SessionStart", source: "startup" },
      { session_id: result.sessionId, hook_event_name: "SessionEnd", reason: "other" },
      { session_id: "11111111-2222-4333-8444-555555555555", hook_event_name: "SessionStart" },
      { hook_event_name: "SessionEnd" },
    ]) {
      const hook = io(app.root, JSON.stringify(input));
      expect(await runCli(["workspace", "hook", "--provider", "claude"], hook.io)).toBe(0);
      // A SessionStart handler's output would reach the model's context.
      expect(hook.stdout).toEqual([]);
    }
    const types = await eventTypes(app.repository);
    expect(
      types.filter(
        (type) => type.startsWith("terminal.session.") || type.startsWith("application."),
      ),
    ).toEqual([
      "application.workspace.started",
      "terminal.session.launch_prepared",
      "terminal.session.launched",
      "terminal.session.ended",
    ]);
  });
});

describe("agents joining a conversation", () => {
  it("routes the owner's turn, gives a mentioned agent its own member workspace, and keeps the lead", async () => {
    const app = await fixture();
    const lead = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const researcher = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "researcher",
      origin: "team",
    });
    const started = await startWorkspaceFromInstruction({
      instruction,
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const workspaceId = started.workspaceId;

    expect(await routeRoomTurn({ workspaceId, text: "Keep going." })).toEqual({
      agents: [lead.agentId],
    });
    expect(
      await routeRoomTurn({ workspaceId, text: `@${researcher.displayName} is it in seconds?` }),
    ).toEqual({ agents: [researcher.agentId] });

    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Is the Retry-After header in seconds?",
    });
    expect(joined).toMatchObject({
      status: "joined",
      workspaceId,
      agentId: researcher.agentId,
      resumed: false,
    });
    // The member writes in a worktree of its own, never in the lead's (ADR-0661).
    expect(joined.launch.workingDirectory).not.toBe(started.launch.workingDirectory);
    expect(joined.launch.arguments).not.toContain("dontAsk");
    expect(joined.launch.environment.LERVO_AGENT_ID).toBe(researcher.agentId);
    expect(joined.launch.initialInput).toBe("Is the Retry-After header in seconds?");
    expect(
      (await git(app.repository, "worktree", "list")).includes(joined.launch.workingDirectory),
    ).toBe(true);

    const workspaces = (await listWorkspaces()).workspaces;
    // The member workspace never lists as a conversation of its own.
    expect(workspaces.map((workspace) => workspace.workspaceId)).toEqual([workspaceId]);
    expect(workspaces[0]).toMatchObject({
      sessionId: started.sessionId,
      agentId: lead.agentId,
      participants: [lead.agentId, researcher.agentId],
      sessions: [
        { agentId: lead.agentId, sessionId: started.sessionId, access: "write" },
        { agentId: researcher.agentId, sessionId: joined.sessionId, access: "write" },
      ],
    });

    // The owner's instructions for the lead reach its session with the room (pli_713c2e93).
    await addAgentInstruction({
      repositoryRoot: app.repository,
      agentId: lead.agentId,
      expectedRevision: lead.revision,
      kind: "persona",
      text: "차분하고 짧게 말해요.",
      source: { via: "terminal", messageIds: [], saidAt: "2026-12-03T00:00:00.000Z" },
    });
    // Each agent's session learns who it is, who else is here, and how a mention works.
    const block = await roomText(started.sessionId);
    expect(block).toContain(
      "The owner's instructions for you, in the owner's own words; follow them in every reply:\n- (persona) 차분하고 짧게 말해요.",
    );
    expect(block).toContain(
      `you are ${lead.displayName}, the Developer, in this conversation with ${researcher.displayName} (Researcher)`,
    );
    expect(block).toContain("`lervo work assign --to <agent ID>");
    expect(block).toContain(
      "When you assign, ask, or return work, name the agent with @Name in your turn's last message, so the conversation shows the hand-over. A name in text calls nobody.",
    );
    expect(block).toContain("joins this conversation and works in its own worktree");
    expect(block).not.toContain("cannot change files");
    const member = await roomText(joined.sessionId);
    expect(member).toContain(`you are ${researcher.displayName}, the Researcher`);
    // Another agent's instructions are never in a session's room.
    expect(member).not.toContain("The owner's instructions for you");
    // A member writes in its own worktree and learns where each agent works.
    expect(member).not.toContain("cannot change files");
    expect(member).toContain("write only in yours");
    expect(member).toContain(`- You: ${joined.launch.workingDirectory}`);
    expect(member).toContain(`- ${lead.displayName}: ${started.launch.workingDirectory}`);
    // Every agent learns how to hand work to a teammate, with the teammate's ID, and the channels.
    expect(member).toContain(`${lead.displayName} (Developer, ${lead.agentId})`);
    // Every agent learns when to open a sub-conversation, and how to hand one to a teammate.
    expect(member).toContain("Open a sub-conversation of this one for a long, separate stream");
    expect(member).toContain("add `--lead <agent ID>` to give it to the teammate whose work it is");
    expect(member).toContain("Never message another session through a provider's own tools");
    expect(await roomText("00000000-0000-4000-8000-000000000000")).toBeNull();

    // Joining again continues the member's session in its own worktree, and reopening still
    // opens the lead's, once the provider ran the member's session.
    await providerRan(joined.sessionId, joined.launch.workingDirectory);
    const again = await joinWorkspaceRoom({ workspaceId, agentId: researcher.agentId });
    expect(again).toMatchObject({ resumed: true, sessionId: joined.sessionId });
    expect(again.lead).toBeUndefined();
    expect(again.launch.workingDirectory).toBe(joined.launch.workingDirectory);
    expect(again.launch.arguments).toEqual(expect.arrayContaining(["--resume"]));
    // A resting member whose transcript reached the bound takes its next turn in a new session
    // that continues the old one (ADR-0821), and the next launch after it ran removes the old one.
    const memberSession = {
      sessionId: joined.sessionId,
      workingDirectory: joined.launch.workingDirectory,
    };
    await truncate(claudeTranscriptPath(memberSession), HOSTED_TRANSCRIPT_BOUND_BYTES);
    // A session host that does not say it carries the conversation resumes the member as before.
    expect(await joinWorkspaceRoom({ workspaceId, agentId: researcher.agentId })).toMatchObject({
      resumed: true,
      sessionId: joined.sessionId,
    });
    const rotated = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Check the footer.",
      carriesContinues: true,
    });
    expect(rotated).toMatchObject({ resumed: false, continues: joined.sessionId });
    expect(rotated.sessionId).not.toBe(joined.sessionId);
    expect(rotated.launch.workingDirectory).toBe(joined.launch.workingDirectory);
    expect(rotated.launch.initialInput).toContain("Check the footer.");
    // That record holds no compaction, so the new session starts without the old one's context, and
    // the launch record says why (ADR-1168).
    const launchedContext = async () =>
      (await readHostedLaunchRecords(hostedLaunchRecordsPath())).findLast(
        ({ sessionId }) => sessionId === rotated.sessionId,
      )?.context;
    expect(rotated.launch.arguments).not.toContain("--fork-session");
    expect(await launchedContext()).toBe(CONTEXT_NOT_CARRIED.uncompacted);
    await appendFile(
      claudeTranscriptPath(memberSession),
      '\n{"type":"system","subtype":"compact_boundary"}\n',
    );
    // A session host that refused it gets the same session from the next join, which now takes the
    // context along.
    const repeated = await joinWorkspaceRoom({
      workspaceId,
      agentId: researcher.agentId,
      instruction: "Check the footer.",
      carriesContinues: true,
    });
    expect(repeated).toMatchObject({ sessionId: rotated.sessionId, continues: joined.sessionId });
    const from = repeated.launch.arguments.indexOf("--resume");
    expect(repeated.launch.arguments.slice(from, from + 5)).toEqual([
      "--resume",
      joined.sessionId,
      "--fork-session",
      "--session-id",
      rotated.sessionId,
    ]);
    expect(repeated.launch.initialInput).toContain("Check the footer.");
    expect(await launchedContext()).toBe(CONTEXT_CARRIED);
    await providerRan(rotated.sessionId, rotated.launch.workingDirectory);
    const after = await joinWorkspaceRoom({ workspaceId, agentId: researcher.agentId });
    expect(after).toMatchObject({ resumed: true, sessionId: rotated.sessionId });
    expect(after.continues).toBeUndefined();
    expect(await launchedContext()).toBeUndefined();
    await expect(stat(claudeTranscriptPath(memberSession))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await openRanWorkspace(workspaceId)).sessionId).toBe(started.sessionId);
    expect((await listWorkspaces()).workspaces).toHaveLength(1);

    await expect(
      joinWorkspaceRoom({ workspaceId, agentId: `agt_${"0".repeat(24)}`, instruction: "Hi." }),
    ).rejects.toMatchObject({ code: "mention_target_inactive" });
  });
});

describe("members who joined before ADR-0661", () => {
  it("joins a reader again as a member with its next turn (ADR-0664)", async () => {
    const app = await fixture();
    const lead = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const reader = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "researcher",
      origin: "team",
    });
    const started = await startWorkspaceFromInstruction({
      instruction,
      repository: app.projectId,
      participants: [lead.agentId],
    });
    const workspaceId = started.workspaceId;
    const path = hostedLaunchRecordsPath();
    const [leadRecord] = await roomSessionRecords(path, workspaceId);
    // A session that joined by a mention before members wrote: it reads in the lead's worktree.
    const { participants: _participants, ...reading } = leadRecord!;
    await recordHostedLaunch(path, {
      ...reading,
      sessionId: "00000000-0000-4000-8000-00000000aaaa",
      agentId: reader.agentId,
      access: "read",
    });
    // A turn without one, such as reopening, continues the reader's own session once it ran.
    await providerRan("00000000-0000-4000-8000-00000000aaaa", started.launch.workingDirectory);
    const resumed = await joinWorkspaceRoom({ workspaceId, agentId: reader.agentId });
    expect(resumed.sessionId).toBe("00000000-0000-4000-8000-00000000aaaa");
    // A delivered turn joins it again as a member, in a worktree of its own.
    const joined = await joinWorkspaceRoom({
      workspaceId,
      agentId: reader.agentId,
      instruction: "Add the retry budget.",
    });
    expect(joined.sessionId).not.toBe("00000000-0000-4000-8000-00000000aaaa");
    expect(joined.launch.workingDirectory).not.toBe(started.launch.workingDirectory);
    expect(joined.launch.arguments).not.toContain("dontAsk");
    const listed = (await listWorkspaces()).workspaces.find(
      (item) => item.workspaceId === workspaceId,
    );
    expect(listed?.sessions).toContainEqual({
      agentId: reader.agentId,
      sessionId: joined.sessionId,
      access: "write",
    });
  });
});

describe("conversations an agent starts", () => {
  it("nests a conversation an agent starts under the one it came from, until its lead marks it done (ADR-0666)", async () => {
    const app = await fixture();
    const ciel = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const parent = await startWorkspaceFromInstruction({
      instruction,
      repository: app.projectId,
      participants: [ciel.agentId],
    });
    // The parent's session carries its conversation, so what it starts nests there.
    expect(parent.launch.environment.LERVO_CONVERSATION_ID).toBe(parent.workspaceId);
    const as = {
      ...process.env,
      LERVO_AGENT_ID: ciel.agentId,
      LERVO_CONVERSATION_ID: parent.workspaceId,
    };
    const sub = await startAgentConversation(
      { instruction, repository: app.projectId, startedBy: ciel.agentId, title: "Retry budget" },
      as,
    );
    const listed = (await listWorkspaces()).workspaces.find(
      (workspace) => workspace.workspaceId === sub.workspaceId,
    );
    expect(listed).toMatchObject({ parentWorkspaceId: parent.workspaceId });
    expect(listed?.doneAt).toBeUndefined();
    // The parent's block names it among its open sub-conversations.
    expect(await roomText(parent.sessionId)).toContain(
      `"Retry budget" (${sub.workspaceId}), led by`,
    );
    // Closed with its worktree left on disk, it is no conversation of the list any more.
    const at = new Date().toISOString();
    await markHostedWorkspaceRetired(hostedLaunchRecordsPath(), sub.workspaceId, at);
    const open = (await listWorkspaces()).workspaces.map(({ workspaceId }) => workspaceId);
    expect(open).not.toContain(sub.workspaceId);
    expect(open).toContain(parent.workspaceId);
  });

  it("prepares the agent's own conversation and opens its lead from the delivered first turn", async () => {
    const app = await fixture();
    const ciel = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    // Ciel works in a conversation whose session host answers questions with choices.
    await startWorkspaceFromInstruction({
      instruction,
      repository: app.projectId,
      participants: [ciel.agentId],
      questions: true,
    });
    const started = await startAgentConversation(
      {
        instruction,
        repository: app.projectId,
        startedBy: ciel.agentId,
        title: "Fix retry budget",
      },
      { ...process.env, LERVO_AGENT_ID: ciel.agentId },
    );
    const waits = () => pendingStart(pendingStartsPath(), started.workspaceId, ciel.agentId);
    expect(await waits()).toMatchObject({ title: "Fix retry budget", text: instruction });
    const listed = (await listWorkspaces()).workspaces.find(
      (workspace) => workspace.workspaceId === started.workspaceId,
    );
    expect(listed).toMatchObject({ title: "Fix retry budget", agentId: ciel.agentId });
    // Opening it while its first turn waits starts nothing and records nothing: that turn starts
    // the session, under the ID the conversation was prepared with.
    const records = () => readFile(resolve(app.state, "hosted-launches.json"), "utf8");
    const before = await records();
    await expect(openWorkspace(started.workspaceId)).rejects.toMatchObject({
      code: "workspace_not_started",
    });
    expect(await records()).toBe(before);

    // The delivery that opens it gives the lead its own prepared session, with write access.
    const opened = await joinWorkspaceRoom({
      workspaceId: started.workspaceId,
      agentId: ciel.agentId,
      instruction: "[Lervo room] From Ciel (Developer):\nFix the retry budget.",
    });
    expect(opened).toMatchObject({ lead: true, sessionId: started.sessionId, resumed: false });
    expect(opened.launch.arguments).not.toContain("dontAsk");
    // The conversation it started answers questions with choices, as Ciel's own session does.
    expect(opened.launch.arguments).toContain("--permission-prompt-tool");
    expect(opened.launch.initialInput).toBe(
      "[Lervo room] From Ciel (Developer):\nFix the retry budget.",
    );
    expect(await waits()).toBeNull();
    expect((await openRanWorkspace(started.workspaceId)).sessionId).toBe(started.sessionId);
  });

  it("hands a conversation to a teammate, who leads it and writes", async () => {
    const app = await fixture();
    const bora = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const machining = await registerAgent({
      repositoryRoot: app.repository,
      roleId: "developer",
      origin: "team",
    });
    const as = { ...process.env, LERVO_AGENT_ID: bora.agentId };
    const started = await startAgentConversation(
      {
        instruction,
        repository: app.projectId,
        startedBy: bora.agentId,
        lead: machining.agentId,
        title: "Port the verifier",
      },
      as,
    );
    const waits = () => pendingStart(pendingStartsPath(), started.workspaceId, machining.agentId);
    expect(await waits()).toMatchObject({ text: instruction });
    const listed = (await listWorkspaces()).workspaces.find(
      (workspace) => workspace.workspaceId === started.workspaceId,
    );
    expect(listed).toMatchObject({ agentId: machining.agentId, participants: [machining.agentId] });
    const opened = await joinWorkspaceRoom({
      workspaceId: started.workspaceId,
      agentId: machining.agentId,
      instruction: "[Lervo room] From Bora (Developer):\nPort the verifier.",
    });
    expect(opened).toMatchObject({ lead: true, sessionId: started.sessionId });
    expect(opened.launch.arguments).not.toContain("dontAsk");
    expect(await waits()).toBeNull();

    // A lead whose session ran and stopped resumes as the conversation's own session to receive it.
    await providerRanWorkspace(started.workspaceId);
    const resumed = await joinWorkspaceRoom({
      workspaceId: started.workspaceId,
      agentId: machining.agentId,
      instruction: "[Lervo room] From Bora (Developer):\nThen start step 2.",
    });
    expect(resumed).toMatchObject({ lead: true, resumed: true, sessionId: started.sessionId });

    // Only the calling session's agent starts, and only for an active teammate.
    await expect(
      startAgentConversation(
        {
          instruction,
          repository: app.projectId,
          startedBy: bora.agentId,
          lead: machining.agentId,
        },
        { ...process.env, LERVO_AGENT_ID: machining.agentId },
      ),
    ).rejects.toMatchObject({ code: "agent_not_caller" });
    await expect(
      startAgentConversation(
        {
          instruction,
          repository: app.projectId,
          startedBy: bora.agentId,
          lead: `agt_${"0".repeat(24)}`,
        },
        as,
      ),
    ).rejects.toMatchObject({ code: "participant_invalid" });
  });
});
