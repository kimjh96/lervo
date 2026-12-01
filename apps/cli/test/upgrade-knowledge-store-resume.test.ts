import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import type { CliIo } from "../src/types.js";
import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStageOptions,
} from "../src/upgrade-knowledge-store-stage.js";

type Forge = KnowledgeStoreMigrationContext["forge"];
type Pull = Awaited<ReturnType<Forge["createPullRequest"]>> & { head: string };

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-resume-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"c".repeat(24)}`;
const rulePath = `docs/instructions/generated/${ruleId}.md`;
const ruleText = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${ruleId}\n    authority: explicit_user\n---\n\n# Keep replies short\n\nReply in two sentences.\n`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
}

async function write(root: string, path: string, content: string): Promise<void> {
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
class FakeForge implements Forge {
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

async function repository(): Promise<string> {
  const base = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-resume-"));
  roots.push(base);
  const remote = join(base, "remote.git");
  const root = join(base, "checkout");
  git(base, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await mkdir(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_upgrade_resume" }));
  await write(root, rulePath, ruleText);
  await write(root, ".lervo/knowledge/source-lineage/ab/lineage.json", '{"lineage":1}\n');
  await write(root, ".prettierignore", "node_modules/\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: seed");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "--quiet", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  await activate(root);
  return root;
}

function run() {
  return {
    appliedStages: [] as string[],
    skippedStages: [],
    notices: [] as { stage: string; summary: string; undo: string }[],
    confirmExclusion: async () => undefined,
  };
}

async function upgrade(root: string, options: KnowledgeStoreStageOptions) {
  const stage = await inspectKnowledgeStoreStage(root, true, options);
  const receipt = run();
  await applyKnowledgeStoreStep(
    { repositoryRoot: root, stages: { knowledgeStore: stage } as never },
    receipt,
    options,
  );
  return { stage, receipt };
}

async function phases(root: string, planId: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const ledger = readKnowledgeStore(storage);
    return {
      authority: ledger.authorities.get(storage.manifest.projectId),
      phases: ledger.migrations.get(planId)?.phases.map((phase) => phase.phase) ?? [],
    };
  } finally {
    await storage.close();
  }
}

describe("lervo upgrade --knowledge-store after an interrupted apply", () => {
  it("resumes an apply stopped after `applied` under the same plan and finishes it once", async () => {
    const root = await repository();
    const forge = new FakeForge();
    const options = { forge, restoreReady: true };
    forge.failCreate = true;
    const first = await inspectKnowledgeStoreStage(root, true, options);
    expect(first).toMatchObject({ disposition: "safe_apply", requested: true });
    await expect(
      applyKnowledgeStoreStep(
        { repositoryRoot: root, stages: { knowledgeStore: first } as never },
        run(),
        options,
      ),
    ).rejects.toThrow("interrupted before the cleanup pull request");
    // The authority moved, and the cycle stopped before its cleanup and verify.
    expect(await phases(root, first.planId!)).toEqual({
      authority: "store",
      phases: ["planned", "applied"],
    });

    forge.failCreate = false;
    const { stage, receipt } = await upgrade(root, options);
    expect(stage).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_resume",
      planId: first.planId,
    });
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect(receipt.notices[0]!.summary).toContain(first.planId!);
    expect(forge.pulls).toHaveLength(1);
    expect((await phases(root, first.planId!)).phases).toEqual(["planned", "applied", "verified"]);

    // Run again, the step has nothing left to do.
    const again = await upgrade(root, options);
    expect(again.stage).toMatchObject({ disposition: "current", reason: "store_authority" });
    expect(again.receipt.appliedStages).toEqual([]);
    expect(forge.pulls).toHaveLength(1);
  });

  it("applies the posted plan when the store moved on after it was planned", async () => {
    const root = await repository();
    const forge = new FakeForge();
    const options = { forge, restoreReady: true };
    // Sena posts the plan; another write moves the store before the upgrade runs.
    const storage = await openKnowledgeStoreStorage(root);
    let posted: string;
    try {
      const context = {
        repositoryRoot: root,
        evidenceRoot: root,
        storage,
        forge,
        restoreReady: true,
      };
      posted = (await planKnowledgeStoreMigration(context, { record: true })).plan.planId;
      const other = new TextEncoder().encode("catalog\n");
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"e".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [
            {
              itemId: `catalog_${"e".repeat(24)}`,
              kind: "catalog_entry",
              contentHash: sha256(other),
            },
          ],
        },
        contents: new Map([[sha256(other), other]]),
        writer: "local",
      });
    } finally {
      await storage.close();
    }
    const { stage, receipt } = await upgrade(root, options);
    expect(stage).toMatchObject({ disposition: "safe_apply", planId: posted });
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect(await phases(root, posted)).toEqual({
      authority: "store",
      phases: ["planned", "applied", "verified"],
    });
  });
});
