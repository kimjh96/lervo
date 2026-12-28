// `lervo upgrade --apply --knowledge-store` resumes an apply that stopped partway through its
// import (Orin, #897 item 6; migration.md "Apply"). The plan names no store version, so the next
// upgrade plans the same plan and finishes it. GitHub and the rollout gate are the only stand-ins;
// the store, Git, and the upgrade stage are real.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_STORE_MIGRATION_BATCH,
  knowledgeStoreMigrationRequestId,
} from "@lervo/repository-knowledge";
import {
  type KnowledgeStoreMigrationContext,
  knowledgeStoreMigrationStatus,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import type { CliIo } from "../src/types.js";
import type { UpgradeReceipt } from "../src/upgrade-format.js";
import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
} from "../src/upgrade-knowledge-store-stage.js";

const interruption = vi.hoisted(() => ({
  requestId: null as string | null,
  /** A batch the store reports applied without writing, the shape of the bug Orin found in #918. */
  droppedRequestId: null as string | null,
}));

type KnowledgeStoreStorage = KnowledgeStoreMigrationContext["storage"];
type KnowledgeStoreMigrationForge = KnowledgeStoreMigrationContext["forge"];
type KnowledgeStoreMigrationPullRequest = NonNullable<
  Awaited<ReturnType<KnowledgeStoreMigrationForge["pullRequest"]>>
>;

/**
 * The real store, whose transactions meet the armed batch: a process that stops between two import
 * versions rolls that batch back, and a dropped batch is answered as written while nothing is.
 */
function interruptible(storage: KnowledgeStoreStorage): KnowledgeStoreStorage {
  const bound = (target: object, key: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const transact = (<T>(work: (transaction: StoreTransaction) => T) =>
    storage.events.transact((transaction) =>
      work({
        ...transaction,
        append: (event) => {
          const { requestId } = event.payload as { requestId?: string };
          if (requestId !== undefined && requestId === interruption.requestId) {
            interruption.requestId = null;
            throw new Error("interrupted between import versions");
          }
          return requestId !== undefined && requestId === interruption.droppedRequestId
            ? ({ inserted: false, redactions: [] } as never)
            : transaction.append(event);
        },
      }),
    )) as KnowledgeStoreStorage["events"]["transact"];
  const events = new Proxy(storage.events, {
    get: (target, key) => (key === "transact" ? transact : bound(target, key)),
  });
  return new Proxy(storage, {
    get: (target, key) => (key === "events" ? events : bound(target, key)),
  });
}
type StoreTransaction = Parameters<Parameters<KnowledgeStoreStorage["events"]["transact"]>[0]>[0];

class FakeForge implements KnowledgeStoreMigrationForge {
  pulls: (KnowledgeStoreMigrationPullRequest & { head: string })[] = [];
  async openPullRequests(head: string) {
    return this.pulls.filter((pull) => pull.head === head && pull.state === "open");
  }
  async pullRequest(head: string) {
    return this.pulls.filter((pull) => pull.head === head).at(-1) ?? null;
  }
  async createPullRequest(input: { headBranch: string }) {
    const pull = {
      number: 100 + this.pulls.length,
      state: "open" as const,
      headRevision: "",
      mergeCommit: null,
      url: `https://example.test/pull/${100 + this.pulls.length}`,
      head: input.headBranch,
    };
    this.pulls.push(pull);
    return pull;
  }
  async closePullRequest() {}
  async pullRequestByNumber(number: number) {
    return this.pulls.find((pull) => pull.number === number) ?? null;
  }
  async reopenPullRequest() {}
}

const forge = vi.hoisted(() => ({ current: null as unknown }));

// GitHub stands in for `gh`, and every rollout condition is open, as it is once they all land.
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>();
  return {
    ...actual,
    knowledgeStoreMigrationGate: () => null,
    ghKnowledgeStoreMigrationForge: () => forge.current,
    applyKnowledgeStoreMigration: ((context, options) =>
      actual.applyKnowledgeStoreMigration(
        {
          ...context,
          storage: interruptible(context.storage),
          convergenceProposalsStored: true,
          restoreReady: true,
          proposalOfferingReady: true,
        },
        options,
      )) satisfies typeof actual.applyKnowledgeStoreMigration,
  };
});

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-resume-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  forge.current = new FakeForge();
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  interruption.requestId = null;
  interruption.droppedRequestId = null;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"c".repeat(24)}`;
const ruleText = (id: string) =>
  `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${id}\n    authority: explicit_user\n---\n\n# Keep replies short ${id.slice(-3)}\n\nReply in two sentences.\n`;
/** More normalization records than one import version takes, so the import has two versions. */
const recordCount = KNOWLEDGE_STORE_MIGRATION_BATCH + 20;

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8" },
  );
}

async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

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

/** Activates the checkout's event writer at schema 21, as the upgrade's event writer stage does. */
async function activateSchema21(root: string): Promise<void> {
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", "21", "--json"],
      plan.value,
    ),
    plan.stderr.join(""),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", "21", "--apply", planId, "--json"],
      applied.value,
    ),
    applied.stderr.join(""),
  ).toBe(0);
}

/** A checkout pushed to a bare origin, with owner rules and enough records for two versions. */
async function repository(
  records = recordCount,
  rules: readonly string[] = [ruleId],
): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-resume-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const checkout = join(root, "checkout");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await mkdir(checkout);
  git(checkout, "init", "--quiet", "--initial-branch=main");
  await applyInitPlan(await createInitPlan({ root: checkout, projectId: "prj_upgrade_resume" }));
  for (const id of rules)
    await write(checkout, `docs/instructions/generated/${id}.md`, ruleText(id));
  for (let index = 0; index < records; index++)
    await write(
      checkout,
      `.lervo/knowledge/document-normalizations/${String(index).padStart(3, "0")}.yaml`,
      `schemaVersion: 1\nrecord: ${index}\n`,
    );
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "chore: seed");
  git(checkout, "remote", "add", "origin", remote);
  git(checkout, "push", "--quiet", "origin", "main");
  git(checkout, "remote", "set-head", "origin", "main");
  await activateSchema21(checkout);
  return checkout;
}

/** One `lervo upgrade --apply --knowledge-store`: the plan's inspection, then the stage's apply. */
async function upgrade(root: string) {
  const stage = await inspectKnowledgeStoreStage(root, true);
  const run = {
    appliedStages: [] as string[],
    skippedStages: [],
    notices: [] as UpgradeReceipt["notices"],
  };
  await applyKnowledgeStoreStep(
    { repositoryRoot: root, stages: { knowledgeStore: stage } as never },
    { ...run, confirmExclusion: async () => undefined },
  );
  return { stage, run };
}

async function storeState(root: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const status = knowledgeStoreMigrationStatus(storage);
    const ledger = readKnowledgeStore(storage);
    return {
      status,
      version: ledger.version,
      normalizationItems: [...ledger.items.values()].filter(
        (item) => item.kind === "normalization_result",
      ).length,
      hasRule: ledger.items.has(ruleId),
      ruleItems: [...ledger.items.values()].filter((item) => item.kind === "owner_rule").length,
      verifiedChecks: (planId: string) =>
        status.plans
          .find((plan) => plan.planId === planId)!
          .phases.filter((phase) => phase.phase === "verified")
          .at(-1)?.checks,
      importVersions: (planId: string) =>
        [0, 1].map((batch) =>
          ledger.versions.filter(
            (version) => version.requestId === knowledgeStoreMigrationRequestId(planId, batch),
          ),
        ),
    };
  } finally {
    await storage.close();
  }
}

describe("lervo upgrade and an interrupted knowledge-store apply", () => {
  it("resumes the same plan on the next upgrade, and the authority becomes store", async () => {
    const root = await repository();
    const first = await inspectKnowledgeStoreStage(root, true);
    expect(first).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_ready",
      authority: "repository",
    });
    const planId = first.planId!;
    // The first upgrade stops after the import's first version and before its second.
    interruption.requestId = knowledgeStoreMigrationRequestId(planId, 1);
    await expect(upgrade(root)).rejects.toThrow("interrupted between import versions");
    expect(interruption.requestId).toBeNull();
    const interrupted = await storeState(root);
    expect(interrupted.status.authority).toBe("repository");
    expect(interrupted.status.appliedPlanId).toBeNull();
    expect(interrupted.normalizationItems).toBeGreaterThan(0);
    expect(interrupted.normalizationItems).toBeLessThan(recordCount);
    expect(interrupted.importVersions(planId).map((versions) => versions.length)).toEqual([1, 0]);
    expect(
      interrupted.status.plans.find((plan) => plan.planId === planId)?.phases.map((p) => p.phase),
    ).toEqual(["planned"]);

    // The next upgrade plans the same plan, imports the rest, and finishes the move.
    const resumed = await upgrade(root);
    expect(resumed.stage).toMatchObject({ disposition: "safe_apply", planId });
    expect(resumed.run.appliedStages).toEqual(["knowledge_store"]);
    const moved = await storeState(root);
    expect(moved.status.authority).toBe("store");
    expect(moved.status.appliedPlanId).toBe(planId);
    expect(moved.normalizationItems).toBe(recordCount);
    expect(moved.hasRule).toBe(true);
    const phases = moved.status.plans
      .find((plan) => plan.planId === planId)!
      .phases.map((phase) => phase.phase);
    expect(phases.filter((phase) => phase === "applied")).toHaveLength(1);
    expect(phases.at(-1)).toBe("verified");
    // The resumed import published the batch the interruption skipped, and the first only once.
    expect(moved.importVersions(planId).map((versions) => versions.length)).toEqual([1, 1]);

    // A third upgrade finds the move done and its cleanup proposed, and changes nothing.
    expect(await inspectKnowledgeStoreStage(root, true)).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_cleanup_proposed",
      planId,
    });
    expect((await storeState(root)).version).toBe(moved.version);
  }, 120_000);

  it("writes every planned rule when an interrupted import resumes (Orin's #918 reproduction)", async () => {
    // Records first fill most of batch 0; 30 rules, each with its profile, cross the boundary.
    const rules = Array.from(
      { length: 30 },
      (_, index) => `rule_${String(index).padStart(24, "0")}`,
    );
    const records = KNOWLEDGE_STORE_MIGRATION_BATCH - 10;
    const root = await repository(records, rules);
    const planId = (await inspectKnowledgeStoreStage(root, true)).planId!;
    interruption.requestId = knowledgeStoreMigrationRequestId(planId, 1);
    await expect(upgrade(root)).rejects.toThrow("interrupted between import versions");
    const resumed = await upgrade(root);
    const moved = await storeState(root);
    expect(moved.status.authority).toBe("store");
    expect(moved.ruleItems).toBe(rules.length);
    expect(moved.normalizationItems).toBe(records);
    expect(moved.verifiedChecks(planId)?.filter((check) => check.result === "failed")).toEqual([]);
    expect(resumed.run.notices[0]?.summary).toMatch(/^Moved /u);
  }, 120_000);

  it("reports a failed verification as failed in the same upgrade, never as a clean move", async () => {
    const root = await repository();
    const planId = (await inspectKnowledgeStoreStage(root, true)).planId!;
    // The store answers batch 1 as applied without holding its items, so item_count fails.
    interruption.droppedRequestId = knowledgeStoreMigrationRequestId(planId, 1);
    const { run } = await upgrade(root);
    const moved = await storeState(root);
    expect(moved.verifiedChecks(planId)).toContainEqual({
      checkId: "item_count",
      result: "failed",
    });
    expect(run.notices).toHaveLength(1);
    expect(run.notices[0]!.summary).toMatch(/^Verification FAILED \(.*item_count.*\)/u);
    expect(run.notices[0]!.summary).not.toMatch(/^Moved /u);
    expect(run.notices[0]!.undo).toBe(`lervo knowledge store restore --plan ${planId}`);
  }, 120_000);
});
