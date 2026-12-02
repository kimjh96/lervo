import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { GATE_HELD_EXIT, runKnowledgeGate } from "../src/knowledge-gate-command.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
const path = `docs/instructions/generated/${ruleId}.md`;

/** A repository with one committed owner rule, deleted and staged. */
async function deletedRule(email = "someone@example.com"): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-deletion-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", email);
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(resolve(root, path), "# Use Korean.\n\nRespond in Korean.\n");
  await writeFile(resolve(root, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: start");
  git("rm", "-q", path);
  return root;
}

async function gate(root: string, environment: NodeJS.ProcessEnv) {
  const stderr: string[] = [];
  const code = await runKnowledgeGate(
    ["--action", "commit"],
    { cwd: root, stdout: () => undefined, stderr: (message) => stderr.push(message) },
    { PATH: process.env.PATH, HOME: process.env.HOME, ...environment },
  );
  return { code, stderr: stderr.join("") };
}

describe("an owner rule deleted without the owner's words (pli_96f6034c)", () => {
  it.each([
    ["an agent", { LERVO_AGENT_ID: `agt_${"b".repeat(24)}` }],
    ["a Claude session", { CLAUDE_CODE_SESSION_ID: "session-1" }],
    ["a Codex session", { CODEX_THREAD_ID: "thread-1" }],
  ])("holds the commit of %s", async (_name, environment) => {
    const root = await deletedRule();
    const held = await gate(root, environment);
    expect(held.code).toBe(GATE_HELD_EXIT);
    expect(held.stderr).toContain(`deletes owner rule ${ruleId} without the owner's words`);
    expect(held.stderr).toContain("lervo knowledge instruction retire");
    expect(held.stderr).toContain(`git restore --staged --worktree ${path}`);
  });

  it("holds a rule moved out of its folder as a deletion", async () => {
    const root = await deletedRule();
    execFileSync("git", ["-C", root, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", root, "checkout", "-q", "--", path]);
    execFileSync("git", ["-C", root, "mv", path, "old-rule.md"]);
    expect((await gate(root, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).toBe(GATE_HELD_EXIT);
  });

  it("lets a person's commit and Lervo's own commit run", async () => {
    const person = await deletedRule();
    expect((await gate(person, {})).code).not.toBe(GATE_HELD_EXIT);
    const lervo = await deletedRule("knowledge@lervo.invalid");
    expect((await gate(lervo, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).not.toBe(
      GATE_HELD_EXIT,
    );
  });

  it("lets an AI's commit run that deletes no owner rule", async () => {
    const root = await deletedRule();
    execFileSync("git", ["-C", root, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", root, "checkout", "-q", "--", path]);
    execFileSync("git", ["-C", root, "rm", "-q", "README.md"]);
    expect((await gate(root, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).not.toBe(
      GATE_HELD_EXIT,
    );
  });
});
