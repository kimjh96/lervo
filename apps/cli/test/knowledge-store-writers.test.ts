import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  knowledgeProposalItemId,
  knowledgeRuleProfileItemId,
  knowledgeSkillItemId,
  listDurableInstructionCandidates,
  knowledgeFrozenListPaths,
  sha256,
  storeDurableInstructionCandidate,
  withKnowledgeFrozenList,
  withPolicyKnowledgeAuthority,
  type DocumentFreshnessCandidateV1,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  listKnowledgeSkills,
  readDeliverableKnowledgeRules,
  readInstructionApplyFailures,
  readKnowledgeContent,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { convergenceKnowledgeStoreAt } from "../../../packages/repository-knowledge-runtime/src/convergence-store-results.js";
import {
  pendingKnowledgeProposalsAt,
  withPendingKnowledgeProposals,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-proposal-debt.js";
import { knowledgeProposalAttentionItems } from "../src/knowledge-proposal-attention.js";
import { attentionLervoDebt } from "../src/repository-health-lervo-debt.js";
import { lintKnowledgeStoreMode } from "../../../packages/repository-knowledge/src/knowledge-store-lint.js";
// The store-mode format check CI runs (scripts/quality/run-prettier.mjs), an untyped script.
const formatOwnership = "../../../scripts/quality/lib/format-ownership.mjs";
const { frozenFormatListProblems } = (await import(formatOwnership)) as {
  frozenFormatListProblems(root: string, changedPaths: () => Promise<string[]>): Promise<string[]>;
};
import {
  convergenceWaitingStatus,
  runConvergenceByWriteRoute,
} from "../../../packages/repository-knowledge-runtime/src/convergence-write-route.js";
import { routeVerifiedFreshness } from "../../../packages/repository-knowledge-runtime/src/freshness-store-proposal.js";
import {
  materializePracticeByRoute,
  retirePracticeByRoute,
} from "../../../packages/repository-knowledge-runtime/src/practice-store-materialization.js";
import type { InstructionCaptureContext } from "../../../packages/repository-knowledge-runtime/src/instruction-capture-assessment.js";
import type { PracticeCandidate } from "../../../packages/repository-knowledge-runtime/src/practice-state.js";
import { readPracticeState } from "../../../packages/repository-knowledge-runtime/src/practice-store.js";
import { applyStoredInstructionCandidates } from "../src/durable-instruction-auto-apply.js";
import { runEventContractCommand } from "../src/event-contract-command.js";
import { inspectInstructionCatalog } from "../src/instruction-catalog.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
  readInstructionCaptureAttention,
} from "../src/instruction-capture-attention.js";
import { runCli } from "../src/main.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-writers-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const oldRuleId = `rule_${"a".repeat(24)}`;
const oldRule = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${oldRuleId}\n---\n\n# Restrict work to one host\n\nRun Lervo on the Mac only.\n`;
const statement: GroundedDurableInstruction = {
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title: "Keep both hosts available",
  statement: "Resolve Mac and WSL conflicts without restricting work to one host.",
  exceptions: [],
  risk: "low",
  conflict: "none",
  confidence: "high",
  reasonIds: [],
};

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

/** Activates the checkout's event writer at `schema`, as the follower does after an upgrade. */
async function activate(root: string, schema: 19 | 20): Promise<void> {
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--json"],
      plan.value,
    ),
    plan.stderr.join(""),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--apply", planId, "--json"],
      applied.value,
    ),
    applied.stderr.join(""),
  ).toBe(0);
}

/** A committed clone of one project; every clone on this host shares its knowledge store. */
async function clone(schema: 19 | 20 = 20): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-writers-"));
  roots.push(root);
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nRead README.md.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledgewriter1" }));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture");
  await activate(root, schema);
  return root;
}

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** Moves the project's authority to the store, as migration apply does, with one owner rule. */
async function migrate(root: string): Promise<void> {
  await withStore(root, async (storage) => {
    const bytes = new TextEncoder().encode(oldRule);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"1".repeat(24)}`,
        origin: "owner",
        baseVersion: 0,
        afterRequestIds: [],
        changes: [{ itemId: oldRuleId, kind: "owner_rule", contentHash: sha256(bytes) }],
      },
      contents: new Map([[sha256(bytes), bytes]]),
      writer: "local",
    });
    storage.events.append({
      eventId: "evt_knowledgewritermig1",
      projectId: storage.manifest.projectId,
      runId: "run_knowledgewritermig1",
      sessionId: "ses_knowledgewritermig1",
      type: "knowledge.migration.recorded",
      schemaVersion: 20,
      occurredAt: "2026-12-01T08:00:00.000Z",
      actor: { kind: "system" },
      policyVersion: sha256("lervo.knowledge-store.v1"),
      payload: {
        projectId: storage.manifest.projectId,
        repositoryId: storage.manifest.projectId,
        planId: `kmp_${"2".repeat(24)}`,
        phase: "applied",
        itemCount: 1,
        planDigest: sha256("plan"),
        storeVersion: 1,
        occurredAt: "2026-12-01T08:00:00.000Z",
      },
    });
  });
}

async function storeCandidate(root: string, instruction: GroundedDurableInstruction) {
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: root,
    supplementalSources: [],
  });
  const storage = await openProjectStorage(root);
  const projectId = storage.manifest.projectId;
  await storage.close();
  const plan = await createDurableInstructionPlan({
    repositoryRoot: root,
    projectId,
    requestDigest: sha256(instruction.statement!),
    resolverResultDigest: `sha256:${"e".repeat(64)}`,
    instruction,
  });
  return storeDurableInstructionCandidate({
    repositoryRoot: root,
    candidate: createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: catalog.sourceSnapshotId,
      instruction,
      now: new Date(),
      instructionCatalogDigest: durableInstructionCatalogDigest(
        catalog.semanticCatalog.canonicalInstructions.entries,
      ),
      capture: { source: "terminal_prompt", captureId: `kcap_${"3".repeat(24)}` },
    }),
  });
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("intake routed by knowledgeOwnerWriteRoute (ADR-0687, rollout step 4)", () => {
  it("leaves the repository route as it was: the rule file is written in the checkout", async () => {
    const root = await clone();
    const candidate = await storeCandidate(root, statement);
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await exists(resolve(root, candidate.targetPath))).toBe(true);
    expect(await withStore(root, async (storage) => readKnowledgeStore(storage).version)).toBe(0);
  });

  it("publishes a captured rule to the store with its profile and event, off the base branch too", async () => {
    const root = await clone();
    await migrate(root);
    const candidate = await storeCandidate(root, {
      ...statement,
      operation: "replace",
      statement: `Resolve Mac and WSL conflicts without restricting work to one host; this replaces ${oldRuleId}.`,
      replaces: [`docs/instructions/generated/${oldRuleId}.md`],
    });
    // A store write touches no checkout bytes, so a feature branch does not hold it back.
    await execute("git", ["-C", root, "checkout", "-q", "-b", "feature"]);
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
    expect(await exists(resolve(root, candidate.targetPath))).toBe(false);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(ledger.version).toBe(2);
      expect(ledger.items.get(candidate.ruleId)).toMatchObject({ kind: "owner_rule" });
      expect(ledger.items.get(knowledgeRuleProfileItemId(candidate.ruleId))).toMatchObject({
        kind: "rule_profile",
      });
      const changes = storage.events
        .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
        .map((event) => event.payload);
      // The new rule and the rule it names as replaced change in the one version, by the owner.
      expect(changes).toEqual([
        expect.objectContaining({
          ruleId: candidate.ruleId,
          version: 2,
          fromState: null,
          toState: "active",
          by: "owner",
          reason: "stated",
        }),
        expect.objectContaining({
          ruleId: oldRuleId,
          version: 2,
          fromState: "active",
          toState: "superseded",
          by: "owner",
          reason: "newer_statement",
          supersededBy: candidate.ruleId,
        }),
      ]);
      // The replaced rule's text stays in the store for a restore.
      expect(ledger.items.get(oldRuleId)).toMatchObject({ kind: "owner_rule" });
    });
  });

  it("supersedes a dormant rule the statement names, in the version that publishes it", async () => {
    const root = await clone();
    await migrate(root);
    await withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId: oldRuleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      }),
    );
    const candidate = await storeCandidate(root, {
      ...statement,
      operation: "replace",
      statement: `Resolve Mac and WSL conflicts without restricting work to one host; this replaces ${oldRuleId}.`,
      replaces: [`docs/instructions/generated/${oldRuleId}.md`],
    });
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    await withStore(root, async (storage) => {
      // A dormant rule could come back when its scope matches, next to the rule that replaced it,
      // so the owner's naming it supersedes it like an active one.
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
          .map((event) => event.payload)
          .slice(1),
      ).toEqual([
        expect.objectContaining({ ruleId: candidate.ruleId, version: 3, toState: "active" }),
        expect.objectContaining({
          ruleId: oldRuleId,
          version: 3,
          fromState: "dormant",
          toState: "superseded",
          by: "owner",
          reason: "newer_statement",
          supersededBy: candidate.ruleId,
        }),
      ]);
    });
  });

  it("plans a rule whose stored profile cannot be read as not in force", async () => {
    const root = await clone();
    await migrate(root);
    await withStore(root, async (storage) => {
      const bytes = new TextEncoder().encode('{"state":"dormant"}\n');
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"5".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [
            {
              itemId: knowledgeRuleProfileItemId(oldRuleId),
              kind: "rule_profile",
              contentHash: sha256(bytes),
            },
          ],
        },
        contents: new Map([[sha256(bytes), bytes]]),
        writer: "local",
      });
    });
    const planning = (await readStoreInstructionPlanning(root))!;
    const path = `docs/instructions/generated/${oldRuleId}.md`;
    // Delivery does not deliver it, so restating it is a new statement, never already covered;
    // a statement can still name it as replaced.
    expect(planning.inactiveRuleIds.has(oldRuleId)).toBe(true);
    expect(await planning.readTarget(path)).toBeNull();
    expect(await planning.readRule(path)).toBe(oldRule);
  });

  it("holds a rule in a clone whose writer is older, says so, and applies it after the upgrade", async () => {
    const upgraded = await clone(20);
    await migrate(upgraded);
    const lagging = await clone(19);
    const candidate = await storeCandidate(lagging, statement);
    const now = new Date("2026-12-01T09:00:00.000Z");
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: lagging, now: () => now }),
    ).toEqual({ applied: 0, deferred: 1 });
    // Not dropped and not written where no reader looks: queued, with its reason.
    expect(await listDurableInstructionCandidates(lagging)).toHaveLength(1);
    expect(await exists(resolve(lagging, candidate.targetPath))).toBe(false);
    expect((await readInstructionApplyFailures(lagging)).get(candidate.candidateId)).toMatchObject({
      code: "knowledge_writer_upgrade_pending",
      attempts: 1,
    });
    const attention = await readInstructionCaptureAttention(lagging);
    expect(instructionCaptureAttentionItems(attention)[0]!.instruction).toContain(
      "applies after this checkout upgrades (lervo upgrade)",
    );
    expect(instructionCaptureCompactLines(attention, false).join("\n")).toContain(
      "1 held, not in force, until this checkout upgrades",
    );
    // The follower activates schema 20 here; the next cycle writes the held rule to the store.
    await activate(lagging, 20);
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: lagging, now: () => now }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await readInstructionApplyFailures(lagging)).toEqual(new Map());
    expect(
      await withStore(upgraded, async (storage) =>
        readKnowledgeStore(storage).items.get(candidate.ruleId),
      ),
    ).toMatchObject({ kind: "owner_rule" });
  });
});

describe("an owner restating a rule the store holds (ADR-0687, rollout step 4)", () => {
  const request = "Resolve Mac and WSL conflicts without restricting work to one host.";

  /** `lervo knowledge instruction intake`, with the provider's grounding stubbed. */
  async function intake(root: string) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
        stdin: async () => JSON.stringify({ schemaVersion: 1, request }),
      },
      {
        groundProductionRequest: async (input: { provider: "codex" | "claude" }) => ({
          proposal: {
            schemaVersion: 1,
            requestDigest: `sha256:${"a".repeat(64)}`,
            resolver: {
              kind: "provider_adapter",
              providerId: input.provider,
              resultDigest: `sha256:${"b".repeat(64)}`,
            },
            ambiguityReasons: [],
            durableInstruction: statement,
          } as never,
          decision: {
            schemaVersion: 1,
            status: "ready",
            workflowId: "knowledge.instruction.intake",
            effectIds: ["repository.change"],
            capabilityIds: [],
            providerIds: [input.provider],
            authority: "repository_write",
            sourceClasses: ["repository_state"],
            subjectIds: [],
            retrievalQueries: [],
            reasons: [],
          } as never,
        }),
        crossCheckDurableInstruction: async () => ({ verdict: "agree", reasonIds: [] }),
      },
    );
    expect(exitCode, stderr.join("")).toBe(0);
    return JSON.parse(stdout.join("")) as { status: string; ruleId: string; targetPath: string };
  }

  it("reactivates a dormant rule with its event, though its old file is still in the checkout", async () => {
    const root = await clone();
    await migrate(root);
    const first = await intake(root);
    expect(first.status).toBe("applied");
    const { ruleId } = first;
    await withStore(root, async (storage) => {
      await changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
      // The rule file the checkout kept until its cleanup pull request: the same text, which a
      // plan reading the checkout would call current.
      const text = new TextDecoder().decode(
        await readKnowledgeContent(
          storage,
          readKnowledgeStore(storage).items.get(ruleId)!.contentHash,
        ),
      );
      await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
      await writeFile(resolve(root, first.targetPath), text);
    });
    // The owner says it again: it is planned against the store, where the rule is dormant.
    expect(await intake(root)).toMatchObject({ status: "applied", ruleId });
    await withStore(root, async (storage) => {
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
          .map((event) => event.payload)
          .filter((payload) => (payload as { ruleId: string }).ruleId === ruleId),
      ).toEqual([
        expect.objectContaining({ fromState: null, toState: "active", by: "owner" }),
        expect.objectContaining({ fromState: "active", toState: "dormant", by: "lervo" }),
        expect.objectContaining({
          fromState: "dormant",
          toState: "active",
          by: "owner",
          reason: "stated",
        }),
      ]);
      expect(
        (await readDeliverableKnowledgeRules(storage, root)).rules.find(
          (rule) => rule.ruleId === ruleId,
        ),
      ).toMatchObject({ state: "active" });
    });
    // An active rule said again is current: nothing is published.
    expect(await intake(root)).toMatchObject({ status: "current", ruleId });
  });
});

describe("derived writers routed by knowledgeOwnerWriteRoute (ADR-0687, rollout step 4)", () => {
  async function practice(root: string) {
    const storage = await openProjectStorage(root);
    roots.push(stateDirectory);
    const context = {
      storage,
      now: () => new Date("2026-12-01T10:00:00.000Z"),
    } as unknown as InstructionCaptureContext;
    const state = await readPracticeState(root);
    const candidate = {
      candidateId: "kpractice_1",
      state: "reviewed_accepted",
      reason: null,
    } as unknown as PracticeCandidate;
    return { storage, context, state, candidate };
  }
  const draft =
    "---\nname: review-before-merge\ndescription: Review a change before merge.\n---\n\nReview.\n";

  it("learns a reviewed skill into the store, and refuses a name a person's skill takes", async () => {
    const root = await clone();
    await migrate(root);
    const { storage, context, state, candidate } = await practice(root);
    try {
      expect(
        await materializePracticeByRoute(context, state, candidate, {
          name: "review-before-merge",
          draft,
        }),
      ).toBe(true);
      expect(candidate).toMatchObject({ state: "materialized", reason: null });
      expect(await exists(resolve(root, ".agents/skills/review-before-merge/SKILL.md"))).toBe(
        false,
      );
      expect(
        await withStore(root, async (store) => (await listKnowledgeSkills(store)).skills),
      ).toEqual([
        expect.objectContaining({
          itemId: knowledgeSkillItemId("review-before-merge"),
          name: "review-before-merge",
        }),
      ]);
      // Retiring it removes the store item; history keeps it, and the checkout is untouched.
      const skill = {
        name: "review-before-merge",
        path: ".agents/skills/review-before-merge/SKILL.md",
        versionHash: sha256(draft),
        candidateId: "kpractice_1",
        commit: "",
        exposedAt: null,
        reevaluatedAt: null,
      };
      state.generated.push(skill);
      expect(await retirePracticeByRoute(context, state, skill)).toBe(true);
      expect(state.generated).toEqual([]);
      expect(
        await withStore(root, async (store) => (await listKnowledgeSkills(store)).skills),
      ).toEqual([]);

      // A skill a person keeps in the repository under the same name stays the only one.
      await mkdir(resolve(root, ".agents/skills/hand-written"), { recursive: true });
      await writeFile(
        resolve(root, ".agents/skills/hand-written/SKILL.md"),
        "---\nname: hand-written\ndescription: Mine.\n---\n",
      );
      const taken = {
        ...candidate,
        candidateId: "kpractice_2",
        state: "reviewed_accepted",
      } as PracticeCandidate;
      expect(
        await materializePracticeByRoute(context, state, taken, { name: "hand-written", draft }),
      ).toBe(true);
      expect(taken.reason).toBe("user_owned_skill");
      expect(
        await withStore(root, async (store) =>
          store.events
            .list({ afterSeq: 0, limit: 500, types: ["knowledge.write.failed"] })
            .map((event) => event.payload),
        ),
      ).toEqual([expect.objectContaining({ failureCode: "skill_name_taken", origin: "lervo" })]);
    } finally {
      await storage.close();
    }
  });

  it("writes the repository only before migration, and waits in a clone whose writer is older", async () => {
    const upgraded = await clone(20);
    const before = await practice(upgraded);
    try {
      // The repository route returns to the caller, which writes the skill file as before.
      expect(
        await materializePracticeByRoute(before.context, before.state, before.candidate, {
          name: "review-before-merge",
          draft,
        }),
      ).toBe(false);
    } finally {
      await before.storage.close();
    }
    await migrate(upgraded);
    const lagging = await clone(19);
    const held = await practice(lagging);
    try {
      await expect(
        materializePracticeByRoute(held.context, held.state, held.candidate, {
          name: "review-before-merge",
          draft,
        }),
      ).rejects.toThrow("knowledge_writer_upgrade_pending");
      expect(held.candidate).toMatchObject({ state: "reviewed_accepted" });
    } finally {
      await held.storage.close();
    }
  });

  it("stores a verified freshness change as a proposal and leaves the document alone", async () => {
    const root = await clone();
    await migrate(root);
    const storage = await openProjectStorage(root);
    try {
      const candidate = {
        candidateId: `kfresh_${"0".repeat(22)}aa`,
        documentPath: "docs/guide.md",
        state: "verified",
        updatedAt: "2026-12-01T09:00:00.000Z",
      } as unknown as DocumentFreshnessCandidateV1;
      const routed = await routeVerifiedFreshness(
        { storage, now: () => new Date("2026-12-01T10:00:00.000Z") },
        candidate,
      );
      expect(routed).toMatchObject({ state: "suggested" });
      await withStore(root, async (store) => {
        expect(
          readKnowledgeStore(store).items.get(knowledgeProposalItemId(candidate.candidateId)),
        ).toMatchObject({ kind: "document_proposal" });
        expect(
          store.events
            .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
            .map((event) => event.payload),
        ).toEqual([
          expect.objectContaining({
            kind: "freshness",
            state: "stored",
            documentPathDigest: sha256("docs/guide.md"),
          }),
        ]);
      });
      expect(await exists(resolve(root, "docs/guide.md"))).toBe(false);
    } finally {
      await storage.close();
    }
  });

  it("runs convergence over the repository, then with the store, and says why a held route waits", async () => {
    const root = await clone();
    const storage = await openProjectStorage(root);
    try {
      const routes: string[] = [];
      const run = async (knowledgeStore: unknown) => {
        routes.push(knowledgeStore === undefined ? "repository" : "store");
        return { state: "idle" } as never;
      };
      await runConvergenceByWriteRoute(storage, run);
      await migrate(root);
      await runConvergenceByWriteRoute(storage, run);
      expect(routes).toEqual(["repository", "store"]);
    } finally {
      await storage.close();
    }
    const outstanding = { state: "retry_scheduled", reason: "x", outstanding: 2 } as never;
    expect(
      convergenceWaitingStatus(outstanding, {
        route: "held",
        reason: "knowledge_writer_upgrade_pending",
        writableEventSchemaVersion: 19,
      }),
    ).toMatchObject({
      state: "waiting_authority",
      reason: "knowledge_writer_upgrade_pending",
      outstanding: 2,
    });
    // A store it could not read leaves the route unknown, so convergence does not guess.
    expect(convergenceWaitingStatus(outstanding, null)).toMatchObject({
      reason: "knowledge_store_unreadable",
    });
    const idle = { state: "idle", reason: null } as never;
    expect(convergenceWaitingStatus(idle, null)).toBe(idle);
  });

  it("stores reviewed normalization as proposals and records, writing no repository byte", async () => {
    const root = await clone();
    await migrate(root);
    const recordId = `knormdoc_${"d".repeat(24)}`;
    const recordPath = `.lervo/knowledge/document-normalizations/dd/${recordId}.yaml`;
    const record = `schemaVersion: 1\nrecordId: ${recordId}\nsourcePath: docs/guide.md\n`;
    const obsoletePath = `.lervo/knowledge/document-normalizations/ee/knormdoc_${"e".repeat(24)}.yaml`;
    const store = convergenceKnowledgeStoreAt(root);
    // An earlier record of the same source, which the plan deletes.
    await store.storeNormalization(
      {
        operations: [
          {
            path: obsoletePath,
            action: "create",
            content: `recordId: knormdoc_${"e".repeat(24)}\n`,
          },
        ],
      } as never,
      new Date("2026-12-01T09:00:00.000Z"),
    );
    expect((await store.normalizationRecords()).map((stored) => stored.path)).toEqual([
      obsoletePath,
    ]);
    const result = await store.storeNormalization(
      {
        operations: [
          {
            path: "docs/guide.md",
            action: "update",
            ownership: "user",
            content: "# Guide\n\nNormalized.\n",
            expectedCurrentHash: sha256("# Guide\n"),
          },
          { path: "docs/new.md", action: "unchanged" },
          { path: recordPath, action: "create", content: record },
          { path: obsoletePath, action: "delete", expectedCurrentHash: sha256("x") },
        ],
      } as never,
      new Date("2026-12-01T09:01:00.000Z"),
    );
    expect(result.proposals).toEqual([expect.objectContaining({ documentPath: "docs/guide.md" })]);
    expect(result.records).toEqual([
      { path: recordPath, change: "stored" },
      { path: obsoletePath, change: "removed" },
    ]);
    // Readers find the record under its repository path; the deleted one is gone.
    expect(await store.normalizationRecords()).toEqual([{ path: recordPath, content: record }]);
    await withStore(root, async (storage) => {
      const proposalItemId = knowledgeProposalItemId("normalization:docs/guide.md");
      const proposal = JSON.parse(
        new TextDecoder().decode(
          await readKnowledgeContent(
            storage,
            readKnowledgeStore(storage).items.get(proposalItemId)!.contentHash,
          ),
        ),
      );
      expect(proposal).toEqual({
        schemaVersion: 1,
        kind: "normalization",
        documentPath: "docs/guide.md",
        baseContentHash: sha256("# Guide\n"),
        contentHash: sha256("# Guide\n\nNormalized.\n"),
        frozenListRemovals: [],
      });
      // The proposed bytes are in the store's CAS by hash, so a large document fits.
      expect(
        new TextDecoder().decode(await readKnowledgeContent(storage, proposal.contentHash)),
      ).toBe("# Guide\n\nNormalized.\n");
      expect(
        storage.events
          .list({ types: ["knowledge.proposal.recorded"] })
          .map((event) => event.payload),
      ).toEqual([
        expect.objectContaining({
          kind: "normalization",
          state: "stored",
          documentPathDigest: sha256("docs/guide.md"),
        }),
      ]);
    });
    expect(await exists(resolve(root, "docs/guide.md"))).toBe(false);
    expect(await exists(resolve(root, recordPath))).toBe(false);
    // The same result stored again publishes nothing.
    const version = result.storeVersion;
    const again = await store.storeNormalization(
      {
        operations: [
          {
            path: "docs/guide.md",
            action: "update",
            content: "# Guide\n\nNormalized.\n",
            expectedCurrentHash: sha256("# Guide\n"),
          },
          { path: recordPath, action: "create", content: record },
        ],
      } as never,
      new Date("2026-12-01T09:02:00.000Z"),
    );
    expect(again.storeVersion).toBe(version);
  });

  it("stores reviewed canonical drafts as proposals, replacing an earlier one for a document", async () => {
    const root = await clone();
    await migrate(root);
    const store = convergenceKnowledgeStoreAt(root);
    const at = new Date("2026-12-01T09:00:00.000Z");
    await store.storeCanonicalization(
      [{ path: "docs/a.md", beforeHash: null, content: "A\n" }],
      at,
    );
    const later = await store.storeCanonicalization(
      [{ path: "docs/a.md", beforeHash: null, content: "A, revised\n" }],
      at,
    );
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      const proposals = [...ledger.items.values()].filter(
        (item) => item.kind === "document_proposal",
      );
      expect(proposals).toHaveLength(1);
      const manifest = JSON.parse(
        new TextDecoder().decode(await readKnowledgeContent(storage, proposals[0]!.contentHash)),
      );
      expect(manifest).toMatchObject({
        kind: "canonicalization",
        documentPath: "docs/a.md",
        contentHash: sha256("A, revised\n"),
      });
      // Schema 20's proposal event admits no canonical kind, so none is recorded.
      expect(storage.events.list({ types: ["knowledge.proposal.recorded"] })).toEqual([]);
      expect(ledger.version).toBe(later.storeVersion);
    });
    expect(await exists(resolve(root, "docs/a.md"))).toBe(false);
  });

  it("shows stored proposals no document holds yet as Lervo debt, until each is applied", async () => {
    const root = await clone();
    // While the repository holds its knowledge there is no store debt to show.
    expect(await pendingKnowledgeProposalsAt(root)).toBeNull();
    await migrate(root);
    const store = convergenceKnowledgeStoreAt(root);
    const proposed = "# Guide\n\nNormalized.\n";
    await store.storeNormalization(
      { operations: [{ path: "docs/guide.md", action: "create", content: proposed }] } as never,
      new Date("2026-12-01T09:00:00.000Z"),
    );
    await store.storeCanonicalization(
      [{ path: "docs/specs/new.md", beforeHash: null, content: "# New\n" }],
      new Date("2026-12-01T09:05:00.000Z"),
    );
    const pending = await pendingKnowledgeProposalsAt(root);
    expect(pending).toEqual({
      count: 2,
      byKind: { freshness: 0, normalization: 1, canonicalization: 1 },
      oldestSince: "2026-12-01T09:00:00.000Z",
    });
    const [item] = knowledgeProposalAttentionItems(pending);
    expect(item).toMatchObject({
      kind: "knowledge_proposal_pending",
      state: "lervo_debt",
      count: 2,
      since: "2026-12-01T09:00:00.000Z",
    });
    expect(attentionLervoDebt(item!)).toEqual({
      source: "knowledge_proposal_pending",
      reason: "knowledge_proposal_offer_pending",
      since: null,
    });
    const status = await withPendingKnowledgeProposals(
      { state: "current" } as never,
      root,
      new Date("2026-12-01T10:00:00.000Z"),
    );
    expect(status.pendingProposals).toEqual({
      count: 2,
      byKind: { freshness: 0, normalization: 1, canonicalization: 1 },
      oldestAgeMilliseconds: 60 * 60_000,
    });
    // A pull request that applies the proposed bytes clears that proposal from the debt.
    await mkdir(resolve(root, "docs/specs"), { recursive: true });
    await writeFile(resolve(root, "docs/guide.md"), proposed);
    await writeFile(resolve(root, "docs/specs/new.md"), "# New\n");
    expect(await pendingKnowledgeProposalsAt(root)).toBeNull();
  });

  it("stores X, then Y, then X again as three results, keeping X", async () => {
    const root = await clone();
    await migrate(root);
    const store = convergenceKnowledgeStoreAt(root);
    const at = new Date("2026-12-01T09:00:00.000Z");
    const draft = (content: string) => [{ path: "docs/a.md", beforeHash: null, content }];
    await store.storeCanonicalization(draft("X\n"), at);
    await store.storeCanonicalization(draft("Y\n"), at);
    await store.storeCanonicalization(draft("X\n"), at);
    await withStore(root, async (storage) => {
      const item = readKnowledgeStore(storage).items.get(
        knowledgeProposalItemId("canonicalization:docs/a.md"),
      )!;
      const manifest = JSON.parse(
        new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash)),
      );
      expect(manifest.contentHash).toBe(sha256("X\n"));
    });
  });

  it("names the frozen-list line a proposal to a listed path drops, so applying it passes CI", async () => {
    const root = await clone();
    await migrate(root);
    // After the cleanup: store authority in the policy, and the frozen list naming the guide.
    const frozen = withKnowledgeFrozenList("node_modules/\n", ["docs/guide.md", "docs/kept.md"]);
    await mkdir(resolve(root, "docs"), { recursive: true });
    await writeFile(resolve(root, ".prettierignore"), frozen);
    const policy = resolve(root, ".lervo/knowledge/policy.yaml");
    await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
    await writeFile(resolve(root, "docs/guide.md"), "# Guide\n");
    await writeFile(resolve(root, "docs/kept.md"), "# Kept\n");
    await writeFile(resolve(root, "docs/other.md"), "# Other\n");
    const store = convergenceKnowledgeStoreAt(root);
    const proposed = "# Guide\n\nNormalized.\n";
    await store.storeNormalization(
      {
        operations: [
          { path: "docs/guide.md", action: "update", content: proposed },
          { path: "docs/other.md", action: "update", content: "# Other\n\nNormalized.\n" },
        ],
      } as never,
      new Date("2026-12-01T09:00:00.000Z"),
    );
    const storage = await openProjectStorage(root);
    try {
      await routeVerifiedFreshness({ storage, now: () => new Date("2026-12-01T10:00:00.000Z") }, {
        candidateId: `kfresh_${"0".repeat(22)}bb`,
        documentPath: "docs/kept.md",
        state: "verified",
        updatedAt: "2026-12-01T09:00:00.000Z",
      } as unknown as DocumentFreshnessCandidateV1);
    } finally {
      await storage.close();
    }
    const content = async (sourceId: string) =>
      withStore(root, async (storage) =>
        JSON.parse(
          new TextDecoder().decode(
            await readKnowledgeContent(
              storage,
              readKnowledgeStore(storage).items.get(knowledgeProposalItemId(sourceId))!.contentHash,
            ),
          ),
        ),
      );
    const guide = await content("normalization:docs/guide.md");
    expect(guide.frozenListRemovals).toEqual(["docs/guide.md"]);
    expect((await content("normalization:docs/other.md")).frozenListRemovals).toEqual([]);
    expect((await content(`kfresh_${"0".repeat(22)}bb`)).frozenListRemovals).toEqual([
      "docs/kept.md",
    ]);

    // Applying the guide's proposal without its line fails the store-mode format check.
    await writeFile(resolve(root, "docs/guide.md"), proposed);
    expect(await frozenFormatListProblems(root, async () => ["docs/guide.md"])).toEqual([
      "docs/guide.md changed but is still in the frozen list; delete its line.",
    ]);
    // Applied as the proposal names it, the same change deletes the line, and both checks pass.
    const lines = frozen
      .split("\n")
      .filter((line) => !guide.frozenListRemovals.some((path: string) => line === `/${path}`));
    await writeFile(resolve(root, ".prettierignore"), lines.join("\n"));
    expect(
      await frozenFormatListProblems(root, async () => ["docs/guide.md", ".prettierignore"]),
    ).toEqual([]);
    expect(knowledgeFrozenListPaths(lines.join("\n"))).toEqual(["docs/kept.md"]);
    expect(
      await lintKnowledgeStoreMode(root, { knowledge: { authority: "store" } } as never),
    ).toEqual([]);
  });
});
