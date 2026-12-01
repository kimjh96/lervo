// A repository with a bare remote, a fake forge, and an event writer at schema 21, for tests of
// the knowledge store migration and of convergence under store authority. Each test sets its own
// LERVO_USER_STATE_DIRECTORY, so every store it opens is its own.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { KnowledgeStoreMigrationContext } from "@lervo/repository-knowledge-runtime";
import { expect } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import type { CliIo } from "../src/types.js";

export type Forge = KnowledgeStoreMigrationContext["forge"];
export type Pull = Awaited<ReturnType<Forge["createPullRequest"]>> & { head: string };

export const ruleId = `rule_${"c".repeat(24)}`;
export const rulePath = `docs/instructions/generated/${ruleId}.md`;
export const ruleText = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${ruleId}\n    authority: explicit_user\n---\n\n# Keep replies short\n\nReply in two sentences.\n`;

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
}

export async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

function io(root: string, stdin = "") {
  const stdout: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => stdin,
    stdout: (message) => stdout.push(message),
    stderr: () => undefined,
  };
  return { value, stdout };
}

/** Activates the checkout's event writer at schema 21, as the follower does after an upgrade. */
async function activate(root: string): Promise<void> {
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const args = ["activate", "--stdin", "--schema-version", "21", "--json"];
  const plan = io(root, evidence.stdout.join(""));
  expect(await runEventContractCommand(args, plan.value)).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
  expect(await runEventContractCommand([...args, "--apply", planId], applied.value)).toBe(0);
}

/** A forge that records pull requests; `failCreate` stands in for a crash before the cleanup. */
export class FakeForge implements Forge {
  pulls: Pull[] = [];
  failCreate = false;
  async openPullRequests(head: string) {
    return this.pulls.filter((pull) => pull.head === head && pull.state === "open");
  }
  async pullRequest(head: string) {
    return this.pulls.filter((pull) => pull.head === head).at(-1) ?? null;
  }
  async createPullRequest(input: { headBranch: string }) {
    if (this.failCreate) throw new Error("interrupted before the cleanup pull request");
    const number = 100 + this.pulls.length;
    const pull: Pull = {
      number,
      state: "open",
      headRevision: "",
      mergeCommit: null,
      url: `https://example.test/pull/${number}`,
      head: input.headBranch,
    };
    this.pulls.push(pull);
    return pull;
  }
  async closePullRequest(number: number) {
    this.pulls.find((pull) => pull.number === number)!.state = "closed";
  }
  async pullRequestByNumber(number: number) {
    return this.pulls.find((pull) => pull.number === number) ?? null;
  }
  async reopenPullRequest(number: number) {
    this.pulls.find((pull) => pull.number === number)!.state = "open";
  }
}

/** A committed, pushed repository at schema 21; `seed` adds files before the first commit. */
export async function storeRepository(
  roots: string[],
  seed: Record<string, string> = {},
): Promise<string> {
  const base = await mkdtemp(resolve(tmpdir(), "lervo-store-fixture-"));
  roots.push(base);
  const remote = join(base, "remote.git");
  const root = join(base, "checkout");
  git(base, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await mkdir(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_store_fixture" }));
  await write(root, rulePath, ruleText);
  await write(root, ".lervo/knowledge/source-lineage/ab/lineage.json", '{"lineage":1}\n');
  await write(root, ".prettierignore", "node_modules/\n");
  for (const [path, content] of Object.entries(seed)) await write(root, path, content);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: seed");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "--quiet", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  await activate(root);
  return root;
}
