// The repository, hooks, and records the knowledge delivery tests share (ADR-0687): three owner
// rule files (required, path-scoped, commit-scoped) in a repository whose writer is at schema 20.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
/**
 * The variables a hook or command reads to name its agent and provider session. A test that runs
 * inside an agent's own session would otherwise act as that agent; each test names its own.
 */
const SESSION_VARIABLES = [
  "LERVO_USER_STATE_DIRECTORY",
  "LERVO_AGENT_ID",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
] as const;
const configured = Object.fromEntries(SESSION_VARIABLES.map((name) => [name, process.env[name]]));
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-delivery-state-"));
  roots.push(stateDirectory);
  for (const name of SESSION_VARIABLES) delete process.env[name];
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  for (const name of SESSION_VARIABLES)
    if (configured[name] === undefined) delete process.env[name];
    else process.env[name] = configured[name];
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

export const required = `rule_${"1".repeat(24)}`;
export const pathRule = `rule_${"2".repeat(24)}`;
export const commitRule = `rule_${"3".repeat(24)}`;

export function ruleText(ruleId: string, title: string, fields: string, body: string): string {
  return `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n${fields}---\n\n# ${title}\n\n${body}\n`;
}

const RULES = new Map([
  [
    required,
    ruleText(
      required,
      "Answer the owner in Korean",
      "    weight: required\n",
      "Respond in Korean.",
    ),
  ],
  [
    pathRule,
    ruleText(
      pathRule,
      "Keep CLI modules small",
      "    scope:\n      paths: [apps/**]\n",
      "Split CLI modules by responsibility.",
    ),
  ],
  [
    commitRule,
    ruleText(
      commitRule,
      "Follow the commit convention",
      "    scope:\n      actions: [commit]\n",
      "Use Conventional Commits.",
    ),
  ],
]);

export function io(root: string, stdin = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => stdin,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { value, stdout, stderr };
}

/** Activates the repository's event writer at `schema`, through the command an operator runs. */
export async function selectWriter(root: string, schema: number): Promise<void> {
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--json"],
      plan.value,
    ),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--apply", planId, "--json"],
      applied.value,
    ),
  ).toBe(0);
}

/**
 * A committed repository with three owner rule files and its writer at event schema 20 through 24, or,
 * with `19`, a writer never activated past what `init` gives, so the knowledge store records nothing.
 */
export async function repository(
  schema: 19 | 20 | 21 | 22 | 23 | 24 | 29 | 31 | 32 | 34 = 20,
): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-delivery-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledgedeliv1" }));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await mkdir(resolve(root, "apps"), { recursive: true });
  await writeFile(resolve(root, "apps/a.ts"), "export {};\n");
  for (const [ruleId, text] of RULES)
    await writeFile(resolve(root, `docs/instructions/generated/${ruleId}.md`), text);
  await git("add", "docs", "apps");
  await git("commit", "-q", "-m", "fixture");
  if (schema === 19) return root;
  await selectWriter(root, schema);
  return root;
}

/**
 * Waits until the fixture's own commit is older than anything after it: Git dates a commit by its
 * whole second, so a look for commits since a time in that second would name the fixture's files.
 */
export async function afterFixtureCommit(): Promise<void> {
  await new Promise((done) => setTimeout(done, 1_000 - (Date.now() % 1_000) + 20));
}

/** A linked worktree of the fixture repository `root`, on its own branch and with its manifest. */
export async function sideCheckout(root: string): Promise<string> {
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  const side = `${root}-side`;
  roots.push(side);
  await git("add", ".lervo/project.yaml");
  await git("commit", "-q", "-m", "manifest");
  await git("worktree", "add", "-q", "-b", "side", side);
  return side;
}

/** Commits `path` with `text`, as a script a command ran would. */
export async function commitFile(root: string, path: string, text: string): Promise<void> {
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await writeFile(resolve(root, path), text);
  await git("add", path);
  await git("commit", "-q", "-m", "by a command");
}

export async function hook(root: string, args: string[], input: Record<string, unknown>) {
  const output = io(root, JSON.stringify({ session_id: "session-1", ...input }));
  expect(
    await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2", ...args],
      output.value,
      {
        createTerminalStageObservation: () => new DisabledTerminalStageObservation(),
      },
    ),
  ).toBe(0);
  // A hook with no answer prints nothing, never `{}` (ADR-0827); it reads here as an empty answer.
  const answer = output.stdout.join("");
  expect(answer.trim()).not.toBe("{}");
  return JSON.parse(answer === "" ? "{}" : answer) as {
    hookSpecificOutput?: {
      additionalContext?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
}

export const tool = (
  root: string,
  tool_name: string,
  tool_input: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) =>
  hook(root, ["--knowledge"], {
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input,
    tool_use_id: `toolu_${tool_name}`,
    cwd: root,
    ...extra,
  });

export const sessionStart = (root: string, source: string, extra: Record<string, unknown> = {}) =>
  hook(root, [], { hook_event_name: "SessionStart", source, ...extra });

/** Every `type` event of the project's knowledge store, oldest first. */
export async function storeEvents(root: string, type: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return storage.events
      .list({ afterSeq: 0, limit: 100, types: [type] })
      .map((event) => event.payload as Record<string, unknown>);
  } finally {
    await storage.close();
  }
}

export async function deliveries(root: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return storage.events
      .list({ afterSeq: 0, limit: 100, types: ["knowledge.delivery.recorded"] })
      .map((event) => event.payload as Record<string, unknown>);
  } finally {
    await storage.close();
  }
}
