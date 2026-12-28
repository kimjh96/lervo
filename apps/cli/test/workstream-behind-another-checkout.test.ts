import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  applyTerminalIntegrationPlan,
  canonicalJson,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createTerminalIntegrationPlan,
  CURRENT_WORKSTREAM_PATH,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { prefetchTerminalPromptContext } from "../src/terminal-knowledge-snapshot.js";
import { inspectTerminalLifecycle } from "../src/terminal-lifecycle-inspection.js";

const run = promisify(execFile);
const roots: string[] = [];
const runtimeContent = "#!/usr/bin/env node\nprocess.stdout.write('{}\\n');\n";

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

async function cli(cwd: string, args: string[], stdin?: string): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
    ...(stdin === undefined ? {} : { stdin: async () => stdin }),
  });
  expect(code, `${args.join(" ")}: ${err.join("")}`).toBe(0);
  return out.join("");
}

/**
 * A registered repository with Lervo's terminal integration, committed, and a linked worktree.
 * Its knowledge snapshot is warm, as the resident keeps it.
 */
async function linkedWorktree() {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-linked-")));
  roots.push(base);
  const state = resolve(base, "state");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  const main = resolve(base, "main");
  await git(base, "init", "-q", "--initial-branch", "main", main);
  await writeFile(
    resolve(main, "AGENTS.md"),
    "# Agent instructions\n\nUse repository knowledge.\n",
  );
  await cli(main, ["init"]);
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: main, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: main,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const terminal = await createTerminalIntegrationPlan(main, runtimeContent);
  await applyTerminalIntegrationPlan({
    plan: terminal,
    runtimeContent,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const refreshed = await createKnowledgeMigrationPlan({ repositoryRoot: main, mode: "migrate" });
  if (refreshed.operations.some((item) => item.action !== "unchanged"))
    await applyKnowledgeMigrationPlan(refreshed, new Date(), () => undefined);
  await git(main, "add", "-A");
  await git(main, "commit", "-q", "-m", "base");
  await cli(main, [
    "repository",
    "register",
    "--root",
    main,
    "--registry",
    resolve(state, "repositories.json"),
    "--write",
    "--json",
  ]);
  // The repository's writer selects schema 10, which the plan ledger and stage records need.
  const evidence = await cli(main, ["event-contract", "evidence", "--json"]);
  const planned = JSON.parse(
    await cli(
      main,
      ["event-contract", "activate", "--stdin", "--schema-version", "10", "--json"],
      evidence,
    ),
  ) as { planId: string };
  await cli(
    main,
    [
      "event-contract",
      "activate",
      "--stdin",
      "--schema-version",
      "10",
      "--apply",
      planned.planId,
      "--json",
    ],
    evidence,
  );
  const worktree = resolve(base, "worktree");
  await git(main, "worktree", "add", "-q", "-b", "work", worktree);
  await prefetchTerminalPromptContext(main);
  return { main, worktree };
}

async function events(root: string, types: string[]) {
  const storage = await openProjectStorage(root);
  try {
    return storage.events.list({ types, limit: 1000 });
  } finally {
    await storage.close();
  }
}

const hook = (cwd: string, input: Record<string, unknown>) =>
  cli(cwd, ["terminal", "hook", "--provider", "claude", "--contract", "2"], JSON.stringify(input));

const startWorkstream = (cwd: string) =>
  cli(
    cwd,
    ["workstream", "start", "--stdin", "--apply-now", "--json"],
    JSON.stringify({
      schemaVersion: 1,
      title: "Fix the login form",
      objective: "Make the login form accept a long password.",
      status: "active",
      blockers: [],
      nextActions: [],
      references: [],
      pendingApprovals: [],
      pendingDecisions: [],
    }),
  );

const updateWorkstream = (cwd: string, nextAction: string) =>
  cli(cwd, [
    "workstream",
    "update",
    "--patch",
    JSON.stringify({ nextActions: [nextAction] }),
    "--apply-now",
  ]);

const projectionOf = async (root: string) =>
  JSON.parse(await readFile(resolve(root, CURRENT_WORKSTREAM_PATH), "utf8")) as Record<
    string,
    unknown
  >;

async function submitPrompt(cwd: string): Promise<string> {
  const answer = await hook(cwd, {
    hook_event_name: "UserPromptSubmit",
    session_id: "behind-session",
    turn_id: "turn-1",
    prompt: "Check the login form.",
  });
  return (JSON.parse(answer) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
}

const stop = (cwd: string) =>
  hook(cwd, {
    hook_event_name: "Stop",
    session_id: "behind-session",
    turn_id: "turn-1",
    last_assistant_message: "Checked the login form.",
  });

/** A detached checkout that read the workstream before the branch's own checkout moved it on. */
async function checkoutLeftBehind() {
  const { main, worktree } = await linkedWorktree();
  await startWorkstream(worktree);
  const detached = resolve(main, "..", "detached");
  await git(main, "worktree", "add", "-q", "--detach", detached);
  await prefetchTerminalPromptContext(detached);
  await cli(detached, ["workstream", "current"]);
  expect(await projectionOf(detached)).toMatchObject({ revision: 1 });
  await updateWorkstream(worktree, "Raise the limit.");
  await updateWorkstream(worktree, "Check the raised limit.");
  expect(await projectionOf(detached)).toMatchObject({ revision: 1 });
  return { main, detached };
}

describe("a checkout whose workstream another checkout moved on", () => {
  it("moves forward to the newest revision and gives the turn its whole context", async () => {
    const { main, detached } = await checkoutLeftBehind();

    const context = await submitPrompt(detached);

    expect(context).not.toContain("Lervo context degraded");
    expect(context).toContain("Fix the login form");
    expect(context).toContain("(revision 3)");
    expect(await projectionOf(detached)).toMatchObject({ revision: 3 });
    await stop(detached);
    const [prepared] = await events(main, ["terminal.context.prepared"]);
    const [turn] = await events(main, ["terminal.turn.observed"]);
    expect(turn?.payload).toMatchObject({
      contextEventId: prepared?.eventId,
      finalWorkstreamRevision: 3,
    });
  }, 60_000);

  it("keeps a snapshot that no event recorded, names it, and still records the turn", async () => {
    const { main, detached } = await checkoutLeftBehind();
    const code = "workstream_projection_unrecorded";
    const change = { objective: "Words only this checkout holds." };
    const kept = `${canonicalJson({ ...(await projectionOf(detached)), ...change })}\n`;
    await writeFile(resolve(detached, CURRENT_WORKSTREAM_PATH), kept);

    const context = await submitPrompt(detached);

    expect(context).not.toContain("Lervo context degraded");
    expect(context).toContain(`${code}: Lervo could not verify this checkout's workstream.`);
    expect(context).not.toContain("No workstream continues the checked-out branch.");
    await stop(detached);
    expect(await events(main, ["terminal.turn.observed"])).toHaveLength(1);
    const lifecycle = await inspectTerminalLifecycle(main, undefined, undefined, detached);
    expect(lifecycle.issues.map((issue) => issue.code)).toContain(code);
    expect(await readFile(resolve(detached, CURRENT_WORKSTREAM_PATH), "utf8")).toBe(kept);
  }, 60_000);
});

describe("a checkout whose store has no history of its workstream", () => {
  it.each(["prompt", "stop"] as const)(
    "takes its file as the first history at the %s and records the whole turn",
    async (firstRead) => {
      const { main, detached } = await checkoutLeftBehind();
      const change = { workstreamId: "wks_0123456789abcdef01234567", revision: 7 };
      const kept = `${canonicalJson({ ...(await projectionOf(detached)), ...change })}\n`;
      const hold = () => writeFile(resolve(detached, CURRENT_WORKSTREAM_PATH), kept);
      if (firstRead === "prompt") await hold();

      const context = await submitPrompt(detached);

      if (firstRead === "prompt") {
        expect(context).toContain("(revision 7)");
        expect(context).not.toContain("workstream_history_missing");
      } else await hold();
      await stop(detached);
      const [turn] = await events(main, ["terminal.turn.observed"]);
      expect(turn?.payload).toMatchObject({ finalWorkstreamRevision: 7 });
      const lifecycle = await inspectTerminalLifecycle(main, undefined, undefined, detached);
      expect(lifecycle.issues.map((issue) => issue.code)).not.toContain(
        "workstream_history_missing",
      );
      expect(await readFile(resolve(detached, CURRENT_WORKSTREAM_PATH), "utf8")).toBe(kept);

      await updateWorkstream(detached, "Raise the limit.");
      const history = (await events(main, ["workstream.snapshot.recorded"])).filter(
        (event) => event.payload.workstreamId === change.workstreamId,
      );
      expect(history.map((event) => [event.payload.changeKind, event.payload.revision])).toEqual([
        ["checkout_projection_import", 7],
        [expect.stringMatching(/_update$/u), 8],
      ]);
      expect(history[1]?.payload.previousSnapshotContentHash).toBe(
        history[0]?.payload.snapshotContentHash,
      );
    },
    60_000,
  );

  it("takes its file as the first history at a command, and an update goes on from it", async () => {
    const { main, detached } = await checkoutLeftBehind();
    const projection = resolve(detached, CURRENT_WORKSTREAM_PATH);
    const holdHistoryless = async (workstreamId: string) =>
      writeFile(
        projection,
        `${canonicalJson({ ...(await projectionOf(detached)), workstreamId, revision: 7 })}\n`,
      );
    const kindsOf = async (workstreamId: string) =>
      (await events(main, ["workstream.snapshot.recorded"]))
        .filter((event) => event.payload.workstreamId === workstreamId)
        .map((event) => [event.payload.changeKind, event.payload.revision]);

    await holdHistoryless("wks_0123456789abcdef01234567");
    expect(await cli(detached, ["workstream", "current"])).toContain("revision: 7");
    expect(await kindsOf("wks_0123456789abcdef01234567")).toEqual([
      ["checkout_projection_import", 7],
    ]);

    await holdHistoryless("wks_89abcdef0123456701234567");
    await updateWorkstream(detached, "Raise the limit.");
    expect(await kindsOf("wks_89abcdef0123456701234567")).toEqual([
      ["checkout_projection_import", 7],
      [expect.stringMatching(/_update$/u), 8],
    ]);
  }, 60_000);
});
