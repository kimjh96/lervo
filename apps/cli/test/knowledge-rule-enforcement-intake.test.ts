import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  sha256,
  type DurableInstructionPlan,
  type KnowledgeRuleAction,
  type KnowledgeRuleEnforcement,
} from "@lervo/repository-knowledge";
import {
  placeKnowledgeRuleEnforcementAtWrite,
  readKnowledgeRuleCiChecks,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  formatIntakeEnforcement,
  intakeEnforcementReport,
  placeIntakeRuleEnforcement,
} from "../src/durable-instruction-enforcement.js";
import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID as ruleId,
  storeCommandIo as io,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-rule-enforcement-intake-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const text =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Keep the ADE's motion calm\n\nNo element moves without a reason.\n";
const contentHash = (value: string) => sha256(new TextEncoder().encode(value));

async function migrated(): Promise<string> {
  const root = await storeCommandRepository(roots, text);
  await migrateRulesToStore(root, new Map([[ruleId, text]]), stateDirectory);
  return root;
}

/** Commits one workflow with one job, `rules`. */
async function withWorkflow(root: string): Promise<string> {
  const path = resolve(root, ".github/workflows/rules.yml");
  await mkdir(resolve(root, ".github/workflows"), { recursive: true });
  await writeFile(
    path,
    "name: Rules\non: pull_request\njobs:\n  rules:\n    name: Rule tests\n    runs-on: ubuntu-latest\n    steps: []\n",
  );
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("add", ".github");
  await git("commit", "-q", "-m", "workflow");
  return path;
}

/** A provider that records each call and answers none, so a test sees whether one was made. */
function recording(calls: string[]): KnowledgeRuleScopeAsk {
  return async ({ stage }) => {
    calls.push(stage);
    return { status: "failed" };
  };
}

function enforcement(basedOn: string): KnowledgeRuleEnforcement {
  return {
    basedOn,
    points: [{ point: "turn_words", check: "Each reply keeps the motion calm." }],
    none: null,
    noMechanism: [],
    by: "lervo",
    evidenceRefs: [sha256("proposal"), sha256("check")],
    decidedAt: "2026-12-07T00:00:00.000Z",
  };
}

async function storedEnforcement(root: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    const ledger = readKnowledgeStore(storage);
    return (await readKnowledgeRuleProfile(storage, ledger, ruleId)).enforcement;
  } finally {
    await storage.close();
  }
}

async function written(root: string, value: string, profile?: KnowledgeRuleEnforcement) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await writeOwnerKnowledgeRule(storage, {
      statementId: `kinstruction_${contentHash(value).slice(7, 19)}`,
      ruleId,
      text: value,
      supersedes: [],
      ...(profile === undefined ? {} : { enforcement: profile }),
    });
  } finally {
    await storage.close();
  }
}

describe("the workflows intake proposes ci points from (ADR-0743)", () => {
  it("reads the jobs of each workflow Git tracks", async () => {
    const root = await migrated();
    await withWorkflow(root);
    expect(await readKnowledgeRuleCiChecks(root)).not.toEqual([]);
  });

  it("refuses to read a workflow Git lists that the checkout no longer has, never reading it as no jobs", async () => {
    const root = await migrated();
    await rm(await withWorkflow(root));
    await expect(readKnowledgeRuleCiChecks(root)).rejects.toThrow(/ENOENT/u);
  });

  it.skipIf(process.getuid?.() === 0)(
    "refuses to read a workflow it has no permission to read",
    async () => {
      const root = await migrated();
      const path = await withWorkflow(root);
      await chmod(path, 0o000);
      try {
        await expect(readKnowledgeRuleCiChecks(root)).rejects.toThrow(/EACCES/u);
      } finally {
        await chmod(path, 0o644);
      }
    },
  );
});

describe("intake placing a rule's enforcement (ADR-0743)", () => {
  it("leaves a rule without a profile, and asks no provider, when the workflows cannot be read", async () => {
    const root = await migrated();
    await rm(await withWorkflow(root));
    for (const readCiChecks of [
      undefined,
      async () => {
        throw new Error("git ls-files failed");
      },
    ]) {
      const calls: string[] = [];
      expect(
        await placeKnowledgeRuleEnforcementAtWrite({
          repositoryRoot: root,
          ruleId,
          text: text.replace("without a reason", "without a stated reason"),
          ask: recording(calls),
          now: new Date(),
          ...(readCiChecks === undefined ? {} : { readCiChecks }),
        }),
      ).toEqual({ status: "not_placed", reason: "checks_unreadable" });
      expect(calls).toEqual([]);
    }
  });

  it("keeps the profile the same text already has and asks no provider; a new text is derived", async () => {
    const root = await migrated();
    const output = io(root);
    expect(
      await runKnowledgeRuleEnforcement(
        ["set", ruleId, "--point", "turn_words=the turn judge at Stop"],
        output.value,
        async () => true,
      ),
    ).toBe(0);
    const calls: string[] = [];
    const place = (value: string) =>
      placeKnowledgeRuleEnforcementAtWrite({
        repositoryRoot: root,
        ruleId,
        text: value,
        ask: recording(calls),
        now: new Date(),
        readCiChecks: async () => [],
      });
    expect(await place(text)).toEqual({ status: "kept" });
    expect(calls).toEqual([]);
    expect(await place(text.replace("without a reason", "without a stated reason"))).toEqual({
      status: "not_placed",
      reason: "no_answer",
    });
    expect(calls).toEqual(["derive"]);
  });
  it("places no profile that leaves an action of the derived scope with no point (ADR-0852)", async () => {
    const root = await migrated();
    // The provider proposes a turn-words point, and its independent check rejects none.
    const turnWords: KnowledgeRuleScopeAsk = async ({ stage }) =>
      stage === "check"
        ? {
            status: "answered",
            value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
          }
        : {
            status: "answered",
            value: {
              schemaVersion: 1,
              points: [{ point: "turn_words", check: "Each reply keeps the motion calm." }],
              none: null,
              noMechanism: [],
            },
          };
    const place = (actions: ("push" | "review")[]) =>
      placeKnowledgeRuleEnforcementAtWrite({
        repositoryRoot: root,
        ruleId,
        text: text.replace("without a reason", "without a stated reason"),
        ask: turnWords,
        now: new Date(),
        actions,
        readCiChecks: async () => [],
      });
    expect(await place(["push"])).toEqual({ status: "not_placed", reason: "scope_uncovered" });
    expect(await place(["review"])).toMatchObject({ status: "placed" });
  });
});

describe("intake's placement of a new rule's profile (ADR-0852)", () => {
  it("holds the profile to the scope actions intake derived for the rule", async () => {
    const root = await migrated();
    const next = text.replace("without a reason", "without a stated reason");
    const plan: DurableInstructionPlan = {
      schemaVersion: 1,
      planKind: "durable_instruction_intake",
      planId: "plan_scope",
      status: "ready",
      repositoryRoot: root,
      projectId: "prj_scope",
      requestDigest: contentHash("request"),
      resolverResultDigest: contentHash("resolver"),
      ruleId,
      targetPath: "docs/instructions/generated/rule.md",
      replacedPaths: [],
      heldReplacementPaths: [],
      reasonIds: [],
      operations: [
        {
          path: "docs/instructions/generated/rule.md",
          action: "update",
          ownership: "lervo_generated",
          mediaType: "text/markdown",
          content: next,
          desiredHash: contentHash(next),
        },
      ],
    };
    // The provider proposes only a turn-words point; the text itself names no scope actions.
    const turnWords: KnowledgeRuleScopeAsk = async ({ stage }) =>
      stage === "check"
        ? {
            status: "answered",
            value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
          }
        : {
            status: "answered",
            value: {
              schemaVersion: 1,
              points: [{ point: "turn_words", check: "Each reply keeps the motion calm." }],
              none: null,
              noMechanism: [],
            },
          };
    const place = (actions: KnowledgeRuleAction[]) =>
      placeIntakeRuleEnforcement({
        repositoryRoot: root,
        provider: "claude",
        plan,
        now: new Date(),
        ask: () => turnWords,
        applies: true,
        actions,
      });
    // A derived push the turn's words cannot see leaves the profile unplaced (review of #1931).
    expect(await place(["push"])).toEqual({ status: "not_placed", reason: "scope_uncovered" });
    expect(await place(["assign"])).toMatchObject({ status: "placed" });
  });
});

describe("the version an owner statement publishes (ADR-0743)", () => {
  it("stores a profile decided on the text it publishes, and says so", async () => {
    const root = await migrated();
    const next = text.replace("without a reason", "without a stated reason");
    const profile = enforcement(contentHash(next));
    const decision = await written(root, next, profile);
    expect(decision).toMatchObject({ outcome: "publish", enforcementCarried: true });
    expect(await storedEnforcement(root)).toEqual(profile);
  });

  it("says no profile was stored when the statement was already applied without one", async () => {
    const root = await migrated();
    const next = text.replace("without a reason", "without a stated reason");
    // A statement that brought no profile carried none, though the version stores none either.
    expect(await written(root, next)).toMatchObject({
      outcome: "publish",
      enforcementCarried: false,
    });
    // The request names the statement and its text, not the profile, so the retry publishes nothing.
    expect(await written(root, next, enforcement(contentHash(next)))).toMatchObject({
      outcome: "already_applied",
      enforcementCarried: false,
    });
    expect(await storedEnforcement(root)).toBeUndefined();
  });

  it("leaves out a profile decided on another text, and says it did not store it", async () => {
    const root = await migrated();
    const next = text.replace("without a reason", "without a stated reason");
    const decision = await written(root, next, enforcement(contentHash(text)));
    expect(decision).toMatchObject({ outcome: "publish", enforcementCarried: false });
    expect(await storedEnforcement(root)).toBeUndefined();
  });
  it("leaves out a profile that leaves an action of the text's scope with no point (ADR-0852)", async () => {
    const root = await migrated();
    const next = text.replace("ruleId: x\n", "ruleId: x\n    scope:\n      actions: [push]\n");
    const decision = await written(root, next, enforcement(contentHash(next)));
    expect(decision).toMatchObject({ outcome: "publish", enforcementCarried: false });
    expect(await storedEnforcement(root)).toBeUndefined();
  });
});

describe("what intake reports about the profile (ADR-0743)", () => {
  const placed = { status: "placed", enforcement: enforcement(contentHash(text)) } as const;

  it("reports a derived profile as placed only when the version stored it", () => {
    expect(intakeEnforcementReport(placed, true)).toEqual({
      status: "placed",
      lines: ["turn_words: Each reply keeps the motion calm."],
    });
    expect(intakeEnforcementReport(placed, false)).toEqual({
      status: "not_placed",
      reasonIds: ["rule_changed"],
    });
    expect(intakeEnforcementReport(placed, null)).toEqual({
      status: "not_placed",
      reasonIds: ["not_applied"],
    });
    expect(intakeEnforcementReport({ status: "kept" }, null)).toEqual({ status: "kept" });
    expect(formatIntakeEnforcement(intakeEnforcementReport(placed, false), ruleId)).toContain(
      "enforcement: not decided (rule_changed)",
    );
  });
});
