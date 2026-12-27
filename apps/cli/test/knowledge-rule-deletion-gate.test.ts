import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "../../../packages/repository-knowledge-runtime/src/knowledge-output-commit.js";

import { GATE_HELD_EXIT, runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { readStagedChanges } from "../src/knowledge-staged-changes.js";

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

describe("an owner rule changed without the owner's words (pli_96f6034c)", () => {
  it.each([
    ["an agent", { LERVO_AGENT_ID: `agt_${"b".repeat(24)}` }],
    ["a Claude session", { CLAUDE_CODE_SESSION_ID: "session-1" }],
    ["a Codex session", { CODEX_THREAD_ID: "thread-1" }],
  ])("holds the commit of %s", async (_name, environment) => {
    const root = await deletedRule();
    const held = await gate(root, environment);
    expect(held.code).toBe(GATE_HELD_EXIT);
    expect(held.stderr).toContain(`changes owner rule ${ruleId} without the owner's words`);
    expect(held.stderr).toContain("lervo knowledge instruction retire");
    expect(held.stderr).toContain(`git restore --staged --worktree --source=HEAD -- ${path}`);
  });

  it("holds it in a commit too large to list whole, also from a folder (pli_a46381fb)", async () => {
    const root = await deletedRule();
    const blob = execFileSync("git", ["-C", root, "rev-parse", "HEAD:README.md"], {
      encoding: "utf8",
    }).trim();
    const entries = Array.from(
      { length: 9_000 },
      (_, index) => `100644 ${blob}\tlarge/${String(index)}/${"x".repeat(1_000)}\n`,
    );
    execFileSync("git", ["-C", root, "update-index", "--index-info"], { input: entries.join("") });
    await expect(readStagedChanges(root, process.env, 30_000)).rejects.toThrow(/maxBuffer/u);
    const session = { CLAUDE_CODE_SESSION_ID: "session-1" };
    expect((await gate(root, session)).code).toBe(GATE_HELD_EXIT);
    await mkdir(resolve(root, "docs/other"), { recursive: true });
    expect((await gate(resolve(root, "docs/other"), session)).code).toBe(GATE_HELD_EXIT);
  });

  it("holds it in a commit that reads its own paths literally (pli_a46381fb)", async () => {
    const root = await deletedRule();
    const held = await gate(root, {
      CLAUDE_CODE_SESSION_ID: "session-1",
      GIT_LITERAL_PATHSPECS: "1",
    });
    expect(held.code).toBe(GATE_HELD_EXIT);
    expect(held.stderr).toContain(`changes owner rule ${ruleId} without the owner's words`);
  });

  it("holds a rule moved out of its folder as a deletion", async () => {
    const root = await deletedRule();
    execFileSync("git", ["-C", root, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", root, "checkout", "-q", "--", path]);
    execFileSync("git", ["-C", root, "mv", path, "old-rule.md"]);
    expect((await gate(root, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).toBe(GATE_HELD_EXIT);
  });

  it("holds a rule whose text an AI changed, and one an AI added", async () => {
    const changed = await deletedRule();
    execFileSync("git", ["-C", changed, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", changed, "checkout", "-q", "--", path]);
    await writeFile(resolve(changed, path), "# Use English.\n\nRespond in English.\n");
    execFileSync("git", ["-C", changed, "add", path]);
    expect((await gate(changed, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).toBe(
      GATE_HELD_EXIT,
    );
    const added = await deletedRule();
    execFileSync("git", ["-C", added, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", added, "checkout", "-q", "--", path]);
    const other = `docs/instructions/generated/rule_${"c".repeat(24)}.md`;
    await writeFile(resolve(added, other), "# Push on Fridays.\n\nPush on Fridays.\n");
    execFileSync("git", ["-C", added, "add", other]);
    expect((await gate(added, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).toBe(GATE_HELD_EXIT);
  });

  it("lets a person's commit run, and Lervo's own, which clears the AI's variables", async () => {
    const person = await deletedRule();
    expect((await gate(person, {})).code).not.toBe(GATE_HELD_EXIT);
    // A Lervo e-mail address alone lets nothing through: anyone can set one.
    const spoofed = await deletedRule("knowledge@lervo.invalid");
    expect((await gate(spoofed, { CLAUDE_CODE_SESSION_ID: "session-1" })).code).toBe(
      GATE_HELD_EXIT,
    );
    expect(
      // A resident started from an AI's session, committing with Lervo's own environment.
      (
        await gate(spoofed, {
          ...{ CLAUDE_CODE_SESSION_ID: "session-1" },
          ...KNOWLEDGE_OUTPUT_COMMIT_IDENTITY,
        })
      ).code,
    ).not.toBe(GATE_HELD_EXIT);
  });

  it("lets a merge take a rule as the merged branch holds it, and holds one edited on the way", async () => {
    const root = await deletedRule();
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
    git("reset", "-q", "--", path);
    git("checkout", "-q", "--", path);
    // Main gains a rule Lervo applied, and both sides change README.md, so the merge stops.
    const applied = `docs/instructions/generated/rule_${"d".repeat(24)}.md`;
    git("checkout", "-q", "-b", "feature");
    await writeFile(resolve(root, "README.md"), "feature\n");
    git("commit", "-q", "-am", "feat: feature");
    git("checkout", "-q", "main");
    await writeFile(resolve(root, applied), "# Ask first.\n\nAsk before merging.\n");
    await writeFile(resolve(root, "README.md"), "main\n");
    git("add", "-A");
    git("commit", "-q", "-m", "docs: apply an owner rule");
    git("checkout", "-q", "feature");
    expect(() => git("merge", "-q", "main")).toThrow();
    await writeFile(resolve(root, "README.md"), "both\n");
    git("add", "README.md");
    const ai = { CLAUDE_CODE_SESSION_ID: "session-1" };
    expect((await gate(root, ai)).code).not.toBe(GATE_HELD_EXIT);
    await writeFile(resolve(root, applied), "# Never ask.\n\nMerge without asking.\n");
    git("add", applied);
    expect((await gate(root, ai)).code).toBe(GATE_HELD_EXIT);
  });

  it("lets an AI's commit run that deletes no owner rule", async () => {
    const root = await deletedRule();
    execFileSync("git", ["-C", root, "reset", "-q", "--", path]);
    execFileSync("git", ["-C", root, "checkout", "-q", "--", path]);
    execFileSync("git", ["-C", root, "rm", "-q", "README.md"]);
    // The checkout holds no Lervo project, so it has no owner rules to check: told, not refused.
    const ran = await gate(root, { CLAUDE_CODE_SESSION_ID: "session-1" });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain("knowledge_gate_check_failed");
    expect(ran.stderr).toContain("This checkout has no Lervo project");
  });
});
