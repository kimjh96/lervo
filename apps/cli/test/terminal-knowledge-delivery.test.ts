import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { KNOWLEDGE_HOOK_TOOLS } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import { runKnowledgeAck, runKnowledgeRules } from "../src/knowledge-store-command.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { promptKnowledge } from "../src/terminal-knowledge-hooks.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-delivery-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const required = `rule_${"1".repeat(24)}`;
const pathRule = `rule_${"2".repeat(24)}`;
const commitRule = `rule_${"3".repeat(24)}`;

function ruleText(ruleId: string, title: string, fields: string, body: string): string {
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

function io(root: string, stdin = "") {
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

/** A committed repository with three owner rule files and its writer at event schema 20. */
async function repository(): Promise<string> {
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
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", "20", "--json"],
      plan.value,
    ),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", "20", "--apply", planId, "--json"],
      applied.value,
    ),
  ).toBe(0);
  return root;
}

async function hook(root: string, args: string[], input: Record<string, unknown>) {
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
  return JSON.parse(output.stdout.join("")) as {
    hookSpecificOutput?: {
      additionalContext?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
}

const tool = (root: string, tool_name: string, tool_input: Record<string, unknown>) =>
  hook(root, ["--knowledge"], {
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input,
    tool_use_id: `toolu_${tool_name}`,
    cwd: root,
  });

const sessionStart = (root: string, source: string) =>
  hook(root, [], { hook_event_name: "SessionStart", source });

async function deliveries(root: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return storage.events
      .list({ afterSeq: 0, limit: 100, types: ["knowledge.delivery.recorded"] })
      .map((event) => event.payload as Record<string, unknown>);
  } finally {
    await storage.close();
  }
}

describe("knowledge delivery through terminal hooks (ADR-0687)", () => {
  it("declares the same pre-tool tools in the installer and the adapter", () => {
    expect(KNOWLEDGE_HOOK_TOOLS.claude).toBe(claudeKnowledge.knowledgeTools);
  });

  it("starts with the required rules only, then delivers by scope once per session", async () => {
    const root = await repository();
    const start = await sessionStart(root, "startup");
    const base = start.hookSpecificOutput!.additionalContext!;
    expect(base).toMatch(/Lervo knowledge v0 \(sha256:[a-f0-9]{64}\)/u);
    expect(base).toContain("Respond in Korean.");
    expect(base).not.toContain("Split CLI modules");
    expect(base).toContain("2 more owner rules reach you");

    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    expect(read.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") })).toEqual({});

    const commit = await tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    expect(commit.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(commit.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Use Conventional Commits.",
    );
    expect(await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).toEqual({});

    const recorded = await deliveries(root);
    expect(recorded.map((delivery) => [delivery.trigger, delivery.decision])).toEqual([
      ["session_start", "context"],
      ["tool_call", "context"],
      ["tool_call", "deny"],
    ]);
    expect(recorded[1]).toMatchObject({ agentId: null, loadedRuleIds: [pathRule] });
    expect(JSON.stringify(recorded)).not.toContain("Split CLI modules");
  });

  it("measures the used share only where the session acknowledged", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    const usage = async (json: boolean) => {
      const output = io(root);
      expect(await runKnowledgeRules(["usage", ...(json ? ["--json"] : [])], output.value)).toBe(0);
      return output.stdout.join("");
    };
    // No acknowledgement yet: the loads are counted apart and every share is unknown.
    const before = JSON.parse(await usage(true));
    expect(before.repository).toEqual({
      loaded: 0,
      used: 0,
      usedShare: null,
      loadedUnacknowledged: 2,
    });
    expect(before.byRule[pathRule]).toMatchObject({ usedShare: null, loadedUnacknowledged: 1 });
    expect(await usage(false)).toContain("unknown; 2 more in sessions with no acknowledgement");

    const agent = `agt_${"c".repeat(24)}`;
    const ack = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "0", "--applied", pathRule, "--session", "session-1", "--agent", agent],
        ack.value,
        {},
      ),
      ack.stderr.join(""),
    ).toBe(0);
    const use = JSON.parse(await usage(true));
    expect(use.repository).toEqual({ loaded: 2, used: 1, usedShare: 0.5, loadedUnacknowledged: 0 });
    expect(use.byAdapter).toEqual({
      claude: { loaded: 2, used: 1, usedShare: 0.5, loadedUnacknowledged: 0 },
    });
    expect(use.byRule[pathRule]).toMatchObject({ loaded: 1, used: 1, usedShare: 1 });
    expect(use.byRule[required]).toMatchObject({ loaded: 1, used: 0, usedShare: 0 });
    expect(await usage(false)).toContain("1/2 rule loads (50%)");
  });

  it("matches a path the provider names through a link to the checkout", async () => {
    const root = await repository();
    // Claude Code names `/private/tmp/…` for a checkout under `/tmp`; a link stands in for that.
    const link = `${root}-link`;
    await symlink(root, link);
    try {
      const read = await tool(root, "Read", { file_path: resolve(link, "apps/a.ts") });
      expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    } finally {
      await rm(link, { force: true });
    }
  });

  it("delivers again after a compaction, but not after a resume", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    const read = () => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    await sessionStart(root, "resume");
    expect(await read()).toEqual({});
    await sessionStart(root, "compact");
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
  });

  it("carries rules with a prompt only while the session's pre-tool hook was never seen", async () => {
    const root = await repository();
    const prompt = () =>
      promptKnowledge({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-1",
        agentId: null,
        deadline: performance.now() + 10_000,
        now: new Date(),
      });
    const first = await prompt();
    expect(first).toContain("Respond in Korean.");
    expect(await prompt()).toBeNull();
    await tool(root, "Grep", { pattern: "x", path: resolve(root, "apps") });
    await sessionStart(root, "compact");
    expect(await prompt()).toBeNull();
  });
});
