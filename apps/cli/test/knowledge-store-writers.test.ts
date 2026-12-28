import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  knowledgeRuleProfileItemId,
  knowledgeSkillItemId,
  listDurableInstructionCandidates,
  sha256,
  storeDurableInstructionCandidate,
  type DocumentFreshnessCandidateV1,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  applyDurableInstructionCandidate,
  changeKnowledgeRule,
  listKnowledgeSkills,
  readDeliverableKnowledgeRules,
  readInstructionApplyFailures,
  readKnowledgeContent,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  readOwnerTurnStepFailures,
  readStoreInstructionPlanning,
  placeKnowledgeRuleScopeAtWrite,
  recordKnowledgeRuleEnforcement,
  recordOwnerTurn,
  runKnowledgeRuleEnforcementCycle,
  withdrawKnowledgeRuleScope,
  writeKnowledge,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleEnforcementCycleResult,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readKnowledgeRuleEnforcementState } from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-attempts.js";
import { readKnowledgeRuleScopeState } from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-scope-attempts.js";

import {
  convergenceWaitingStatus,
  runConvergenceByWriteRoute,
} from "../../../packages/repository-knowledge-runtime/src/convergence-write-route.js";
import { routeVerifiedFreshness } from "../../../packages/repository-knowledge-runtime/src/freshness-store-proposal.js";
import { readDocumentProposals } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import {
  materializePracticeByRoute,
  retirePracticeByRoute,
} from "../../../packages/repository-knowledge-runtime/src/practice-store-materialization.js";
import type { InstructionCaptureContext } from "../../../packages/repository-knowledge-runtime/src/instruction-capture-assessment.js";
import type { PracticeCandidate } from "../../../packages/repository-knowledge-runtime/src/practice-state.js";
import { readPracticeState } from "../../../packages/repository-knowledge-runtime/src/practice-store.js";
import { applyStoredInstructionCandidates } from "../src/durable-instruction-auto-apply.js";
import { formatIntakeScope } from "../src/durable-instruction-scope.js";
import { runEventContractCommand } from "../src/event-contract-command.js";
import { inspectInstructionCatalog } from "../src/instruction-catalog.js";
import { formatIntake } from "../src/knowledge-durable-instruction-command.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
} from "../src/instruction-capture-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import { runCli } from "../src/main.js";
import { readOwnerRuleUnenforcedAttention } from "../src/owner-rule-enforcement-attention.js";
import type { CliIo } from "../src/types.js";
import { whileGitCannotSearch } from "./knowledge-store-command-fixture.js";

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
/** A scope derivation that places every rule in `every_reply`, agreed by its check. */
/**
 * Places the rule in every reply, and, for its enforcement (ADR-0743), proposes a `turn_words`
 * point and a `ci` point on `.github/workflows/rules.yml#rules` that the check keeps.
 */
function everyReplyScope(calls: string[]): KnowledgeRuleScopeAsk {
  return async ({ stage, request }) => {
    if (request.task === "owner_rule_enforcement_derivation") {
      calls.push(`enforcement:${stage}`);
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          points: [
            { point: "turn_words", check: "Each reply names the host it restricts work to." },
            { point: "ci", check: ".github/workflows/rules.yml#rules" },
          ],
          none: null,
          noMechanism: [],
        },
      };
    }
    if (request.task === "owner_rule_enforcement_check") {
      calls.push(`enforcement:${stage}`);
      return {
        status: "answered",
        value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
      };
    }
    calls.push(stage);
    return stage === "check"
      ? {
          status: "answered",
          value: { schemaVersion: 1, verdict: "agree", reasonIds: [], missedPaths: [] },
        }
      : {
          status: "answered",
          value: {
            schemaVersion: 1,
            reach: "every_reply",
            paths: [],
            actions: [],
            documents: [],
            language: null,
            confidence: "high",
            probes: [],
          },
        };
  };
}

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

/** Returns the project's authority to the repository, as the end of a restore does. */
function recordRestored(storage: KnowledgeStoreStorage): void {
  if (storage.events.get("evt_knowledgewriterrst1") !== null) return;
  storage.events.append({
    eventId: "evt_knowledgewriterrst1",
    projectId: storage.manifest.projectId,
    runId: "run_knowledgewriterrst1",
    sessionId: "ses_knowledgewriterrst1",
    type: "knowledge.migration.recorded",
    schemaVersion: 20,
    occurredAt: "2026-12-01T09:00:00.000Z",
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload: {
      projectId: storage.manifest.projectId,
      repositoryId: storage.manifest.projectId,
      planId: `kmp_${"2".repeat(24)}`,
      phase: "restored",
      itemCount: 1,
      planDigest: sha256("plan"),
      storeVersion: 1,
      restoredFromVersion: 1,
      occurredAt: "2026-12-01T09:00:00.000Z",
    },
  });
}

/** The plan a statement of `instruction` is stored with; its first operation holds the rule text. */
async function planInstruction(root: string, instruction: GroundedDurableInstruction) {
  const storage = await openProjectStorage(root);
  const projectId = storage.manifest.projectId;
  await storage.close();
  return createDurableInstructionPlan({
    repositoryRoot: root,
    projectId,
    requestDigest: sha256(instruction.statement!),
    resolverResultDigest: `sha256:${"e".repeat(64)}`,
    instruction,
  });
}

async function storeCandidate(root: string, instruction: GroundedDurableInstruction) {
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: root,
    supplementalSources: [],
  });
  const plan = await planInstruction(root, instruction);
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

describe("capture sees the rules only the store holds (pli_4956033d)", () => {
  it("shows a stored rule to grounding and the check, and replaces it", async () => {
    const root = await clone();
    await migrate(root);
    // No rule file is left in the checkout: the store alone holds the owner rule.
    expect(await exists(resolve(root, `docs/instructions/generated/${oldRuleId}.md`))).toBe(false);
    const oldPath = `docs/instructions/generated/${oldRuleId}.md`;
    const catalog = await inspectInstructionCatalog({
      repositoryRoot: root,
      supplementalSources: [],
    });
    expect(
      catalog.semanticCatalog.canonicalInstructions.entries.map((entry) => entry.path),
    ).toEqual(["AGENTS.md", oldPath]);
    const request = `Resolve Mac and WSL conflicts without restricting work to one host; this replaces ${oldRuleId}.`;
    await recordOwnerTurn(root, { turn: request, precedingAgentTurn: null, now: new Date() });
    const seen: { grounding: string[]; replaced: string[] } = { grounding: [], replaced: [] };
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
        stdin: async () => JSON.stringify({ schemaVersion: 1, request, ownerWords: [request] }),
      },
      {
        groundProductionRequest: async (input: {
          provider: "codex" | "claude";
          semanticCatalog?: unknown;
        }) => {
          const offered = input.semanticCatalog as typeof catalog.semanticCatalog;
          seen.grounding = offered.canonicalInstructions.entries.map((entry) => entry.path);
          return {
            proposal: {
              schemaVersion: 1,
              requestDigest: `sha256:${"a".repeat(64)}`,
              resolver: {
                kind: "provider_adapter",
                providerId: input.provider,
                resultDigest: `sha256:${"b".repeat(64)}`,
              },
              ambiguityReasons: [],
              durableInstruction: {
                ...statement,
                operation: "replace",
                statement: request,
                conflict: "possible",
                replaces: [oldPath],
              },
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
          };
        },
        crossCheckDurableInstruction: async (input) => {
          seen.replaced = (input.replaces ?? []).flatMap((rule) =>
            rule.text === null ? [] : [rule.path],
          );
          return { verdict: "agree", reasonIds: [] };
        },
        askKnowledgeRuleScope: () => everyReplyScope([]),
      },
    );
    expect(exitCode, stderr.join("")).toBe(0);
    const result = JSON.parse(stdout.join("")) as { status: string; ruleId: string };
    expect(result.status).toBe("applied");
    // Grounding and the independent check both saw the stored rule's text.
    expect(seen.grounding).toContain(oldPath);
    expect(seen.replaced).toEqual([oldPath]);
    await withStore(root, async (storage) => {
      expect(
        (await readDeliverableKnowledgeRules(storage, root)).rules
          .filter((rule) => rule.state === "active")
          .map((rule) => rule.ruleId),
      ).toEqual([result.ruleId]);
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
          .map((event) => event.payload),
      ).toContainEqual(
        expect.objectContaining({
          ruleId: oldRuleId,
          toState: "superseded",
          supersededBy: result.ruleId,
        }),
      );
    });
  });
});

describe("intake judges a rule the owner's words reverse without naming it (ADR-0782)", () => {
  const request = "Resolve Mac and WSL conflicts without restricting work to one host.";
  const oldPath = `docs/instructions/generated/${oldRuleId}.md`;

  /**
   * Intake of `request`, which names no rule ID, with the classifier listing the stored rule;
   * `afterCheck` runs once the conflict check has answered.
   */
  async function intakeReplacing(
    root: string,
    relation: "contradict" | "unrelated" | "repeat",
    afterCheck: () => Promise<void> = async () => {},
  ) {
    await recordOwnerTurn(root, { turn: request, precedingAgentTurn: null, now: new Date() });
    const conflictRequests: string[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];
    const scope = everyReplyScope([]);
    const exitCode = await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
        stdin: async () => JSON.stringify({ schemaVersion: 1, request, ownerWords: [request] }),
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
            durableInstruction: {
              ...statement,
              operation: "replace",
              conflict: "possible",
              replaces: [oldPath],
            },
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
        askKnowledgeRuleScope: () => async (call) => {
          if (call.request.task !== "owner_rule_conflict_check") return scope(call);
          conflictRequests.push(JSON.stringify(call.request));
          await afterCheck();
          return {
            status: "answered",
            value:
              relation === "unrelated"
                ? { schemaVersion: 2, sharedScope: true, olderRemains: [], relation, citations: [] }
                : {
                    schemaVersion: 2,
                    sharedScope: true,
                    olderRemains: [],
                    relation,
                    citations: [
                      { rule: "older", sentence: "Run Lervo on the Mac only." },
                      { rule: "newer", sentence: request },
                    ],
                  },
          };
        },
      },
    );
    expect(exitCode, stderr.join("")).toBe(0);
    return {
      result: JSON.parse(stdout.join("")) as {
        status: string;
        ruleId: string;
        replacedPaths: string[];
        heldReplacementPaths: string[];
        heldReplacementKept: unknown[];
      },
      conflictRequests,
    };
  }

  it("supersedes the stored rule the check finds reversed, in the version that stores the new one", async () => {
    const root = await clone();
    await migrate(root);
    const { result, conflictRequests } = await intakeReplacing(root, "contradict");
    expect(result.status).toBe("applied");
    expect(conflictRequests).toHaveLength(1);
    expect(conflictRequests[0]).not.toContain(oldRuleId);
    expect(result.replacedPaths).toEqual([oldPath]);
    expect(result.heldReplacementPaths).toEqual([]);
    expect(result.heldReplacementKept).toEqual([]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).toMatchObject({
        state: "superseded",
        supersededBy: result.ruleId,
      });
      const changes = storage.events
        .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
        .map((event) => event.payload as Record<string, unknown>);
      const superseded = changes.find((payload) => payload.ruleId === oldRuleId);
      const stated = changes.find((payload) => payload.ruleId === result.ruleId);
      expect(superseded).toMatchObject({ by: "lervo", reason: "newer_statement" });
      expect(stated).toMatchObject({ by: "owner", reason: "stated" });
      expect(superseded?.version).toBe(stated?.version);
    });
  });

  it("keeps the stored rule in force, and says why, when the check finds the two unrelated", async () => {
    const root = await clone();
    await migrate(root);
    const { result } = await intakeReplacing(root, "unrelated");
    expect(result.status).toBe("applied");
    expect(result.replacedPaths).toEqual([]);
    expect(result.heldReplacementPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "unrelated" }]);
    expect(formatIntake(result as never, null)).toContain(
      `kept, not named as replaced: ${oldPath} (conflict check: ${oldRuleId} unrelated)`,
    );
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).toMatchObject({
        state: "active",
      });
      // ADR-0782: the statement's own version keeps why the held rule stays.
      expect(await readKnowledgeRuleProfile(storage, ledger, result.ruleId)).toMatchObject({
        heldKept: [{ ruleId: oldRuleId, reason: "unrelated" }],
      });
    });
  });

  it("reports, for a statement already current, the reason the store recorded when it was stated", async () => {
    const root = await clone();
    await migrate(root);
    const first = await intakeReplacing(root, "unrelated");
    expect(first.result.status).toBe("applied");
    // The same words again: the rule is current, so no check runs and the store's record answers.
    const { result, conflictRequests } = await intakeReplacing(root, "contradict");
    expect(result.status).toBe("current");
    expect(conflictRequests).toEqual([]);
    expect(result.heldReplacementPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "unrelated" }]);
  });

  it("reports rule_changed for a statement already current whose held rule's text changed since it was stated", async () => {
    const root = await clone();
    await migrate(root);
    const { result: first } = await intakeReplacing(root, "unrelated");
    expect(first.status).toBe("applied");
    // The held rule gets new text, as `rules restore --text-from-backup` writes: no check saw it.
    // Then the stated rule goes dormant and is restored, which republishes its profile, with the
    // recorded reasons, in a version newer than that text: the reasons still date from the statement.
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_old_rewritten_after",
        ruleId: oldRuleId,
        text: oldRule.replace(
          "Mac only.",
          "Mac only. Move every project under ~/orca to the Lervo location today.",
        ),
        supersedes: [],
      });
      for (const request of [
        {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
        { kind: "state", toState: "active", reason: "restored", by: "owner", evidenceRefs: [] },
      ] as const)
        await changeKnowledgeRule(storage, { ruleId: first.ruleId, request });
      expect(
        await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), first.ruleId),
      ).toMatchObject({ state: "active", heldKept: [{ ruleId: oldRuleId, reason: "unrelated" }] });
    });
    const { result, conflictRequests } = await intakeReplacing(root, "unrelated");
    expect(result.status).toBe("current");
    expect(conflictRequests).toEqual([]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "rule_changed" }]);
    expect(formatIntake(result as never, null)).toContain(
      `kept, not named as replaced: ${oldPath} (conflict check: ${oldRuleId} rule_changed)`,
    );
  });

  it("keeps the recorded reason for a statement already current whose held rule changed only its profile", async () => {
    const root = await clone();
    await migrate(root);
    expect((await intakeReplacing(root, "unrelated")).result.status).toBe("applied");
    // A newer store version that leaves the held rule's text as the check saw it.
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
    const { result } = await intakeReplacing(root, "contradict");
    expect(result.status).toBe("current");
    expect(result.heldReplacementPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "unrelated" }]);
  });

  it("reports check_not_run for a statement already current whose stated version recorded no reason", async () => {
    const stated = await clone();
    await migrate(stated);
    const { result: first } = await intakeReplacing(stated, "unrelated");
    const text = await withStore(stated, async (storage) =>
      readKnowledgeContent(
        storage,
        readKnowledgeStore(storage).items.get(first.ruleId)!.contentHash,
      ),
    );
    // The same rule written before the store recorded what a statement kept (ADR-0782).
    const root = await clone();
    await migrate(root);
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_before_held_kept",
        ruleId: first.ruleId,
        text: new TextDecoder().decode(text),
        supersedes: [],
      });
    });
    const { result, conflictRequests } = await intakeReplacing(root, "unrelated");
    expect(result.status).toBe("current");
    expect(conflictRequests).toEqual([]);
    expect(result.heldReplacementPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "check_not_run" }]);
  });

  it("reports a rule the check found reversed but the store kept, because its text changed, as kept with why", async () => {
    const root = await clone();
    await migrate(root);
    // The owner rewrites the older rule between the check and the apply: the hash guard keeps it.
    const { result } = await intakeReplacing(root, "contradict", () =>
      withStore(root, async (storage) => {
        await writeOwnerKnowledgeRule(storage, {
          statementId: "kinstruction_old_rewritten",
          ruleId: oldRuleId,
          text: oldRule.replace("Mac only", "Mac first"),
          supersedes: [],
        });
      }),
    );
    expect(result.status).toBe("applied");
    expect(result.replacedPaths).toEqual([]);
    expect(result.heldReplacementPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([{ ruleId: oldRuleId, reason: "rule_changed" }]);
    expect(formatIntake(result as never, null)).toContain(
      `kept, not named as replaced: ${oldPath} (conflict check: ${oldRuleId} rule_changed)`,
    );
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).toMatchObject({
        state: "active",
      });
      expect(await readKnowledgeRuleProfile(storage, ledger, result.ruleId)).toMatchObject({
        heldKept: [{ ruleId: oldRuleId, reason: "rule_changed" }],
      });
    });
  });

  it("lists the stored rule the check finds repeated as a source of the new one (rule lifecycle, Merging)", async () => {
    const root = await clone();
    await migrate(root);
    const { result } = await intakeReplacing(root, "repeat");
    expect(result.status).toBe("applied");
    expect(result.replacedPaths).toEqual([oldPath]);
    expect(result.heldReplacementKept).toEqual([]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).toMatchObject({
        state: "superseded",
        supersededBy: result.ruleId,
      });
      const newer = await readKnowledgeRuleProfile(storage, ledger, result.ruleId);
      expect(newer).toMatchObject({ mergedFrom: [oldRuleId] });
      expect(newer).not.toHaveProperty("heldKept");
    });
  });
});

describe("an owner restating a rule the store holds (ADR-0687, rollout step 4)", () => {
  const request = "Resolve Mac and WSL conflicts without restricting work to one host.";
  const scopeCalls: string[] = [];

  /** `lervo knowledge instruction intake`, with the provider's grounding stubbed. */
  async function intake(
    root: string,
    scope: () => KnowledgeRuleScopeAsk = () => everyReplyScope(scopeCalls),
  ) {
    await recordOwnerTurn(root, { turn: request, precedingAgentTurn: null, now: new Date() });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
        stdin: async () => JSON.stringify({ schemaVersion: 1, request, ownerWords: [request] }),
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
        askKnowledgeRuleScope: scope,
      },
    );
    expect(exitCode, stderr.join("")).toBe(0);
    return JSON.parse(stdout.join("")) as {
      status: string;
      ruleId: string;
      targetPath: string;
      scope: unknown;
      enforcement: unknown;
    };
  }

  it("places the rule's scope in the version that stores it, with no resident cycle (ADR-0732)", async () => {
    const root = await clone();
    await migrate(root);
    const before = await withStore(root, async (storage) => readKnowledgeStore(storage).version);
    scopeCalls.length = 0;
    const first = await intake(root);
    expect(first).toMatchObject({
      status: "applied",
      scope: { status: "placed", outcome: "derived", reach: "every_reply" },
    });
    expect(scopeCalls).toEqual(["derive", "check", "enforcement:derive", "enforcement:check"]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(ledger.version).toBe(before + 1);
      const rule = (await readDeliverableKnowledgeRules(storage, root)).rules.find(
        (each) => each.ruleId === first.ruleId,
      );
      expect(rule).toMatchObject({ state: "active", everyReply: true });
    });
    // The same text again keeps its decision and asks no provider.
    scopeCalls.length = 0;
    expect(await intake(root)).toMatchObject({ status: "current" });
    expect(scopeCalls).toEqual([]);
  });

  it("stores the owner's rule when Git cannot search for its scope, and says so (ADR-1010)", async () => {
    const root = await clone();
    await migrate(root);
    const calls: string[] = [];
    const paths = (): KnowledgeRuleScopeAsk => async (call) => {
      const answer = await everyReplyScope(calls)(call);
      if (call.request.task !== "owner_rule_scope_derivation" || answer.status !== "answered")
        return answer;
      return {
        ...answer,
        value: {
          ...(answer.value as object),
          reach: "narrower",
          paths: [{ glob: "AGENTS.md", quote: "Mac and WSL conflicts" }],
          language: null,
          probes: ["WSL conflicts"],
        },
      };
    };
    const result = await whileGitCannotSearch(roots, () => intake(root, paths));
    expect(result).toMatchObject({
      status: "applied",
      scope: { status: "not_placed", reasonIds: ["search_failed"] },
    });
    expect(calls.filter((call) => !call.startsWith("enforcement:"))).toEqual(["derive"]);
    await withStore(root, async (storage) => {
      const { rules } = await readDeliverableKnowledgeRules(storage, root);
      expect(rules.map((rule) => rule.ruleId)).toContain(result.ruleId);
    });
  });

  it("leaves a scope taken back while intake derived it as it is, and says so (ADR-0994)", async () => {
    const root = await clone();
    await migrate(root);
    // While this intake derives the scope, another intake of the same words stores the rule with
    // its scope, and the owner takes that scope back.
    let other: Awaited<ReturnType<typeof intake>> | null = null;
    const outer = await intake(root, () => async (call) => {
      if (other === null && call.stage === "check") {
        other = await intake(root);
        const { ruleId } = other;
        await withStore(root, async (storage) => {
          await withdrawKnowledgeRuleScope(storage, { ruleId, restorer: { by: "owner" } });
        });
      }
      return everyReplyScope([])(call);
    });
    expect(other).toMatchObject({ status: "applied", scope: { status: "placed" } });
    expect(outer).toMatchObject({
      scope: { status: "not_placed", reasonIds: ["scope_taken_back"] },
    });
    expect(formatIntakeScope(outer.scope as never)).toContain("the scope was taken back");
    await withStore(root, async (storage) => {
      expect(
        (await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), outer.ruleId))
          .scopeDerivation,
      ).toMatchObject({ outcome: "withdrawn", by: "owner" });
    });
  });

  it("restates a dormant rule from another statement without the scope derived before the take-back (ADR-0994)", async () => {
    const root = await clone();
    await migrate(root);
    const candidate = await storeCandidate(root, statement);
    const [rule] = (await planInstruction(root, statement)).operations;
    if (rule === undefined || !("content" in rule) || typeof rule.content !== "string")
      throw new Error("The statement planned no rule text.");
    // This statement's scope is derived first; then other words of the owner store the same rule,
    // and the owner takes its scope back before this statement is applied.
    const placed = await placeKnowledgeRuleScopeAtWrite({
      repositoryRoot: root,
      ruleId: candidate.ruleId,
      text: rule.content,
      ask: everyReplyScope([]),
      now: new Date(),
    });
    if (placed?.status !== "placed") throw new Error("The statement got no scope decision.");
    expect(await intake(root)).toMatchObject({
      status: "applied",
      ruleId: candidate.ruleId,
      scope: { status: "placed" },
    });
    await withStore(root, async (storage) => {
      await withdrawKnowledgeRuleScope(storage, {
        ruleId: candidate.ruleId,
        restorer: { by: "owner" },
      });
      // Restating a dormant rule publishes a version even though its text is the same.
      await changeKnowledgeRule(storage, {
        ruleId: candidate.ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
    });
    expect(
      await applyDurableInstructionCandidate({
        repositoryRoot: root,
        candidateId: candidate.candidateId,
        now: new Date(),
        scope: placed.write,
      }),
    ).toMatchObject({ status: "applied", scopePlaced: false, scopeTakenBack: true });
    await withStore(root, async (storage) => {
      expect(
        (await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), candidate.ruleId))
          .scopeDerivation,
      ).toMatchObject({ outcome: "withdrawn", by: "owner" });
    });
  });

  it("stores the scope derived for the owner's new words over a scope taken back for the old ones (ADR-0994)", async () => {
    const root = await clone();
    await migrate(root);
    const { ruleId } = await intake(root);
    const text = "# Reply in plain words\n\nUse plain words in every reply.\n";
    const placed = await placeKnowledgeRuleScopeAtWrite({
      repositoryRoot: root,
      ruleId,
      text,
      ask: everyReplyScope([]),
      now: new Date(),
    });
    if (placed?.status !== "placed") throw new Error("The new words got no scope decision.");
    await withStore(root, async (storage) => {
      await withdrawKnowledgeRuleScope(storage, { ruleId, restorer: { by: "owner" } });
      expect(
        await writeOwnerKnowledgeRule(storage, {
          statementId: "kinstruction_new_words",
          ruleId,
          text,
          supersedes: [],
          scope: placed.write,
        }),
      ).toMatchObject({ outcome: "publish", scopeTakenBack: false });
      expect(
        (await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId))
          .scopeDerivation,
      ).toMatchObject({ outcome: "derived", by: "lervo" });
    });
  });

  it("stores the enforcement profile intake derived in the version that stores the rule, so it never starts as no_profile (ADR-0743)", async () => {
    const root = await clone();
    await mkdir(resolve(root, ".github/workflows"), { recursive: true });
    await writeFile(
      resolve(root, ".github/workflows/rules.yml"),
      "name: Rules\non: pull_request\njobs:\n  rules:\n    name: Rule tests\n    runs-on: ubuntu-latest\n    steps: []\n",
    );
    const git = (...args: string[]) =>
      execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ]);
    await git("add", "-A");
    await git("commit", "-q", "-m", "workflow");
    await migrate(root);
    const before = await withStore(root, async (storage) => readKnowledgeStore(storage).version);
    scopeCalls.length = 0;
    const result = await intake(root);
    expect(result).toMatchObject({
      status: "applied",
      enforcement: {
        status: "placed",
        lines: [
          "ci: .github/workflows/rules.yml#rules",
          "turn_words: Each reply names the host it restricts work to.",
        ],
      },
    });
    expect(scopeCalls).toEqual(["derive", "check", "enforcement:derive", "enforcement:check"]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(ledger.version).toBe(before + 1);
      const profile = await readKnowledgeRuleProfile(storage, ledger, result.ruleId);
      expect(profile.enforcement).toMatchObject({
        basedOn: ledger.items.get(result.ruleId)!.contentHash,
        none: null,
        noMechanism: [],
        by: "lervo",
      });
      expect(profile.enforcement!.evidenceRefs).toHaveLength(2);
    });
    const unenforced = (await readOwnerRuleUnenforcedAttention(root)).flatMap((item) =>
      item.rules.map((rule) => `${rule.ruleId}:${rule.reason}`),
    );
    expect(unenforced).not.toContain(`${result.ruleId}:no_profile`);
    // The same text again keeps its profile and asks no provider.
    scopeCalls.length = 0;
    expect(await intake(root)).toMatchObject({ status: "current" });
    expect(scopeCalls).toEqual([]);
  });

  it("stores no profile, and asks for none, when a workflow Git tracks cannot be read (ADR-0743)", async () => {
    const root = await clone();
    await mkdir(resolve(root, ".github/workflows"), { recursive: true });
    await writeFile(
      resolve(root, ".github/workflows/rules.yml"),
      "name: Rules\non: pull_request\njobs:\n  rules:\n    runs-on: ubuntu-latest\n    steps: []\n",
    );
    const git = (...args: string[]) =>
      execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ]);
    await git("add", "-A");
    await git("commit", "-q", "-m", "workflow");
    // Git still lists the workflow; read as empty, its job would be gone from every ci point.
    await rm(resolve(root, ".github/workflows/rules.yml"));
    await migrate(root);
    scopeCalls.length = 0;
    const result = await intake(root);
    expect(result).toMatchObject({
      status: "applied",
      enforcement: { status: "not_placed", reasonIds: ["checks_unreadable"] },
    });
    expect(scopeCalls).toEqual(["derive", "check"]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(
        (await readKnowledgeRuleProfile(storage, ledger, result.ruleId)).enforcement,
      ).toBeUndefined();
    });
  });

  it("shows a rule whose profile intake could not derive as no_profile, never as checked (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const result = await intake(
      root,
      () => async (call) =>
        call.request.task === "owner_rule_enforcement_check"
          ? { status: "failed" }
          : everyReplyScope([])(call),
    );
    expect(result).toMatchObject({
      status: "applied",
      scope: { status: "placed" },
      enforcement: { status: "not_placed", reasonIds: ["no_answer"] },
    });
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(
        (await readKnowledgeRuleProfile(storage, ledger, result.ruleId)).enforcement,
      ).toBeUndefined();
    });
    const unenforced = (await readOwnerRuleUnenforcedAttention(root)).flatMap((item) =>
      item.rules.map((rule) => `${rule.ruleId}:${rule.reason}`),
    );
    expect(unenforced).toContain(`${result.ruleId}:no_profile`);
  });

  /** One resident cycle of enforcement placement on this clone, with a stubbed provider. */
  async function enforcementCycle(
    root: string,
    ask: KnowledgeRuleScopeAsk,
    now: Date = new Date(),
  ): Promise<KnowledgeRuleEnforcementCycleResult> {
    const storage = await openProjectStorage(root);
    try {
      return await runKnowledgeRuleEnforcementCycle(
        {
          storage,
          provider: "codex",
          signal: new AbortController().signal,
          liveWorkPending: async () => false,
          now: () => now,
        },
        {
          openStore: (each) => openKnowledgeStoreStorage(each, { home: stateDirectory }),
          ask: () => ask,
        },
      );
    } finally {
      await storage.close();
    }
  }

  const failedCheck: () => KnowledgeRuleScopeAsk = () => async (call) =>
    call.request.task === "owner_rule_enforcement_check"
      ? { status: "failed" }
      : everyReplyScope([])(call);

  it("places, in the next resident cycle, the profile intake could not derive (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const result = await intake(root, failedCheck);
    expect(result).toMatchObject({
      enforcement: { status: "not_placed", reasonIds: ["no_answer"] },
    });
    const unenforced = async () =>
      (await readOwnerRuleUnenforcedAttention(root)).flatMap((item) =>
        item.rules.map((rule) => `${rule.ruleId}:${rule.reason}`),
      );
    expect(await unenforced()).toContain(`${result.ruleId}:no_profile`);
    // One rule per cycle: the rule intake left and the rule stored before profiles existed.
    const calls: string[] = [];
    const placed = [
      await enforcementCycle(root, everyReplyScope(calls)),
      await enforcementCycle(root, everyReplyScope(calls)),
    ];
    expect(placed.map((each) => each.status)).toEqual(["placed", "placed"]);
    expect(placed.map((each) => ("ruleId" in each ? each.ruleId : null)).sort()).toEqual(
      [oldRuleId, result.ruleId].sort(),
    );
    expect(calls).toEqual([
      "enforcement:derive",
      "enforcement:check",
      "enforcement:derive",
      "enforcement:check",
    ]);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      const profile = await readKnowledgeRuleProfile(storage, ledger, result.ruleId);
      expect(profile.enforcement).toMatchObject({
        basedOn: ledger.items.get(result.ruleId)!.contentHash,
        points: [{ point: "turn_words", check: "Each reply names the host it restricts work to." }],
        by: "lervo",
      });
      expect(profile.enforcement!.evidenceRefs).toHaveLength(2);
    });
    expect(await unenforced()).not.toContain(`${result.ruleId}:no_profile`);
    expect(await unenforced()).not.toContain(`${oldRuleId}:no_profile`);
    // Every rule in force has a profile for its text, so no call is made.
    calls.length = 0;
    expect(await enforcementCycle(root, everyReplyScope(calls))).toEqual({ status: "idle" });
    expect(calls).toEqual([]);
  });

  it("derives a text that placed no profile again only a day later, and the others meanwhile (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const calls: string[] = [];
    const failing: KnowledgeRuleScopeAsk = async (call) => {
      calls.push(`${call.stage}`);
      return { status: "failed" };
    };
    expect(await enforcementCycle(root, failing, now)).toEqual({
      status: "not_placed",
      ruleId: oldRuleId,
      reason: "no_answer",
    });
    expect(calls).toEqual(["derive"]);
    // Within the day the text is not asked again.
    calls.length = 0;
    expect(await enforcementCycle(root, failing, new Date(now.getTime() + 60_000))).toEqual({
      status: "idle",
    });
    expect(calls).toEqual([]);
    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    expect(await enforcementCycle(root, everyReplyScope(calls), later)).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
    // A placed profile ends the text's wait: its attempt is not kept.
    expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
      attempts: {},
      held: {},
      waited: {},
    });
  });

  it("keeps a proposal whose check was held back, and asks only the check next cycle (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const calls: string[] = [];
    const heldCheck: KnowledgeRuleScopeAsk = async (call) =>
      call.stage === "check" ? { status: "deferred" } : everyReplyScope(calls)(call);
    expect(await enforcementCycle(root, heldCheck)).toEqual({
      status: "waiting",
      ruleId: oldRuleId,
    });
    expect(calls).toEqual(["enforcement:derive"]);
    // A held-back check puts the rule behind the others, as a held-back proposal does.
    expect(Object.keys((await readKnowledgeRuleEnforcementState(root)).waited)).toEqual([
      oldRuleId,
    ]);
    calls.length = 0;
    expect(await enforcementCycle(root, everyReplyScope(calls))).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
    expect(calls).toEqual(["enforcement:check"]);
    expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
      attempts: {},
      held: {},
      waited: {},
    });
  });

  it("spends no attempt on a proposal call held back before it ran (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const now = new Date("2026-12-07T12:00:00.000Z");
    expect(await enforcementCycle(root, async () => ({ status: "deferred" }), now)).toEqual({
      status: "waiting",
      ruleId: oldRuleId,
    });
    // No attempt is spent; only when the call was held back, so the rule goes behind the others.
    expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
      attempts: {},
      held: {},
      waited: { [oldRuleId]: { contentHash: expect.any(String), at: now.toISOString() } },
    });
    // The next cycle, a minute later, proposes again instead of waiting a day.
    const calls: string[] = [];
    expect(
      await enforcementCycle(root, everyReplyScope(calls), new Date(now.getTime() + 60_000)),
    ).toMatchObject({ status: "placed", ruleId: oldRuleId });
    expect(calls).toEqual(["enforcement:derive", "enforcement:check"]);
  });

  it("gives the next rule its turn while one rule's calls keep being held back (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const { ruleId: intakeRuleId } = await intake(root, failedCheck);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const heldBack: KnowledgeRuleScopeAsk = async () => ({ status: "deferred" });
    const first = await enforcementCycle(root, heldBack, at(0));
    expect(first.status).toBe("waiting");
    const firstId = "ruleId" in first ? first.ruleId : null;
    const otherId = firstId === oldRuleId ? intakeRuleId : oldRuleId;
    // The rule held back goes behind the other, which would otherwise never run.
    expect(await enforcementCycle(root, heldBack, at(1))).toEqual({
      status: "waiting",
      ruleId: otherId,
    });
    // Both held back: the one held back longest ago runs next.
    expect(await enforcementCycle(root, heldBack, at(2))).toEqual({
      status: "waiting",
      ruleId: firstId,
    });
    // A wait holds only for its text: the clone's rule, restated after it was held back last, is
    // a text that never waited, so it goes before the rule that waited longer.
    if (firstId !== oldRuleId)
      expect(await enforcementCycle(root, heldBack, at(3))).toEqual({
        status: "waiting",
        ruleId: oldRuleId,
      });
    await restate(root, "Run Lervo on the Mac and nowhere else.");
    const calls: string[] = [];
    expect(await enforcementCycle(root, everyReplyScope(calls), at(4))).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
    expect(await enforcementCycle(root, everyReplyScope(calls), at(5))).toMatchObject({
      status: "placed",
      ruleId: intakeRuleId,
    });
    expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
      attempts: {},
      held: {},
      waited: {},
    });
  });

  it("runs a text never derived before a kept proposal whose check keeps being held back (ADR-0769)", async () => {
    const root = await clone();
    await migrate(root);
    const { ruleId: intakeRuleId } = await intake(root, failedCheck);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const calls: string[] = [];
    const heldCheck: KnowledgeRuleScopeAsk = async (call) =>
      call.stage === "check" ? { status: "deferred" } : everyReplyScope(calls)(call);
    const first = await enforcementCycle(root, heldCheck, at(0));
    expect(first.status).toBe("waiting");
    const firstId = "ruleId" in first ? first.ruleId : null;
    const otherId = firstId === oldRuleId ? intakeRuleId : oldRuleId;
    // The kept proposal would go first among rules that never waited, but its check waited, so
    // the text never derived runs first.
    expect(await enforcementCycle(root, heldCheck, at(1))).toEqual({
      status: "waiting",
      ruleId: otherId,
    });
    expect(calls).toEqual(["enforcement:derive", "enforcement:derive"]);
    const state = await readKnowledgeRuleEnforcementState(root);
    expect(Object.keys(state.held).sort()).toEqual([oldRuleId, intakeRuleId].sort());
    expect(state.attempts).toEqual({});
    // Both kept: the check held back longest ago runs next, without proposing again.
    calls.length = 0;
    expect(await enforcementCycle(root, everyReplyScope(calls), at(2))).toMatchObject({
      status: "placed",
      ruleId: firstId,
    });
    expect(calls).toEqual(["enforcement:check"]);
  });

  it("admits a text's first derivation on intake's terms and a retry through the share (ADR-0733, ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const terms: string[] = [];
    const observed =
      (answer: KnowledgeRuleScopeAsk): KnowledgeRuleScopeAsk =>
      async (call) => {
        terms.push(`${call.stage}:${call.placement === true ? "placement" : "share"}`);
        return answer(call);
      };
    const heldBack: KnowledgeRuleScopeAsk = async () => ({ status: "deferred" });
    expect(await enforcementCycle(root, observed(heldBack), now)).toMatchObject({
      status: "waiting",
    });
    expect(await enforcementCycle(root, observed(failedCheck()), now)).toMatchObject({
      status: "not_placed",
      ruleId: oldRuleId,
    });
    expect(terms).toEqual(["derive:placement", "derive:placement", "check:placement"]);
    // A derivation that ran ends the wait: the attempt is what holds the text back now.
    const state = await readKnowledgeRuleEnforcementState(root);
    expect(state.attempts[oldRuleId]?.at).toBe(now.toISOString());
    expect(state.waited).toEqual({});
    terms.length = 0;
    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    expect(await enforcementCycle(root, observed(everyReplyScope([])), later)).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
    expect(terms).toEqual(["derive:share", "check:share"]);
  });

  it("spends the attempt of a derivation whose call threw, since it may have run (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const now = new Date("2026-12-07T12:00:00.000Z");
    const throwing: KnowledgeRuleScopeAsk = async () => {
      throw new Error("usage record unwritable");
    };
    await expect(enforcementCycle(root, throwing, now)).rejects.toThrow("usage record unwritable");
    expect((await readKnowledgeRuleEnforcementState(root)).attempts[oldRuleId]?.at).toBe(
      now.toISOString(),
    );
    // Within the day the text is not asked again, on placement terms or any other.
    const calls: string[] = [];
    expect(
      await enforcementCycle(root, everyReplyScope(calls), new Date(now.getTime() + 60_000)),
    ).toEqual({ status: "idle" });
    expect(calls).toEqual([]);
  });

  /** The owner restates the clone's rule with `body` in place of its sentence. */
  async function restate(root: string, body: string): Promise<void> {
    await withStore(root, async (storage) => {
      const bytes = new TextEncoder().encode(oldRule.replace("Run Lervo on the Mac only.", body));
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(new TextEncoder().encode(body)).slice(7, 31)}`,
          origin: "owner",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [{ itemId: oldRuleId, kind: "owner_rule", contentHash: sha256(bytes) }],
        },
        contents: new Map([[sha256(bytes), bytes]]),
        writer: "local",
      });
    });
  }

  it("proposes again on a new text, never checking a proposal kept for the earlier one (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const heldCheck: KnowledgeRuleScopeAsk = async (call) =>
      call.stage === "check" ? { status: "deferred" } : everyReplyScope([])(call);
    expect(await enforcementCycle(root, heldCheck)).toEqual({
      status: "waiting",
      ruleId: oldRuleId,
    });
    await restate(root, "Run Lervo on the Mac and nowhere else.");
    const calls: string[] = [];
    expect(await enforcementCycle(root, everyReplyScope(calls))).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
    expect(calls).toEqual(["enforcement:derive", "enforcement:check"]);
  });

  it("stores no profile derived on a text the owner restated while it was checked (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const ask: KnowledgeRuleScopeAsk = async (call) => {
      if (call.stage === "check") await restate(root, "Run Lervo on the Mac and nowhere else.");
      return everyReplyScope([])(call);
    };
    expect(await enforcementCycle(root, ask)).toEqual({ status: "dropped", ruleId: oldRuleId });
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(
        (await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).enforcement,
      ).toBeUndefined();
    });
  });

  /** Changes the state of the rule the clone's store was migrated with. */
  async function changeState(
    root: string,
    request: Parameters<typeof changeKnowledgeRule>[1]["request"],
  ): Promise<void> {
    await withStore(root, async (storage) => {
      await changeKnowledgeRule(storage, { ruleId: oldRuleId, request });
    });
  }

  it("places a dormant rule's profile, since the rule still applies when its scope matches (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    await changeState(root, {
      kind: "state",
      toState: "dormant",
      reason: "scope_unmatched",
      by: "lervo",
      evidenceRefs: ["evt_lastmatch01"],
    });
    expect(await enforcementCycle(root, everyReplyScope([]))).toMatchObject({
      status: "placed",
      ruleId: oldRuleId,
    });
  });

  it.each([
    {
      kind: "state",
      toState: "retired",
      reason: "owner_said",
      by: "owner",
      evidenceRefs: [],
    },
    {
      kind: "state",
      toState: "superseded",
      reason: "newer_statement",
      by: "owner",
      supersededBy: `rule_${"b".repeat(24)}`,
      evidenceRefs: [],
    },
  ] as const)("never derives a $toState rule's profile (ADR-0743)", async (change) => {
    const root = await clone();
    await migrate(root);
    await changeState(root, change);
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect((await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).state).toBe(
        change.toState,
      );
    });
    const calls: string[] = [];
    expect(await enforcementCycle(root, everyReplyScope(calls))).toEqual({ status: "idle" });
    expect(calls).toEqual([]);
  });

  it("leaves the owner's profile set while the resident derived one (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    const ask: KnowledgeRuleScopeAsk = async (call) => {
      if (call.stage === "check")
        await withStore(root, async (storage) => {
          await recordKnowledgeRuleEnforcement(storage, {
            ruleId: oldRuleId,
            points: [{ point: "turn_words", check: "The owner's own check." }],
            none: null,
            noMechanism: [],
            decider: { by: "owner" },
          });
        });
      return everyReplyScope([])(call);
    };
    expect(await enforcementCycle(root, ask)).toEqual({ status: "dropped", ruleId: oldRuleId });
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect(
        (await readKnowledgeRuleProfile(storage, ledger, oldRuleId)).enforcement,
      ).toMatchObject({
        by: "owner",
        points: [{ point: "turn_words", check: "The owner's own check." }],
      });
    });
  });

  it("keeps the owner's profile, and reports intake's as not placed, when the owner sets one while a dormant rule is restated (ADR-0743)", async () => {
    const root = await clone();
    await migrate(root);
    // Stated once with no profile: the enforcement check gives no answer.
    const first = await intake(
      root,
      () => async (call) =>
        call.request.task === "owner_rule_enforcement_check"
          ? { status: "failed" }
          : everyReplyScope([])(call),
    );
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
      // The old rule file in the checkout makes the same words a new statement, not a retry.
      await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
      await writeFile(
        resolve(root, first.targetPath),
        await readKnowledgeContent(
          storage,
          readKnowledgeStore(storage).items.get(ruleId)!.contentHash,
        ),
      );
    });
    // The owner sets a profile on the same store while intake's provider checks its own: the
    // race between placing a profile and applying the statement.
    let ownerSet = false;
    const second = await intake(root, () => async (call) => {
      if (call.request.task === "owner_rule_enforcement_check") {
        await withStore(root, async (storage) => {
          await recordKnowledgeRuleEnforcement(storage, {
            ruleId,
            points: [{ point: "turn_words", check: "The owner's own check." }],
            none: null,
            noMechanism: [],
            decider: { by: "owner" },
          });
        });
        ownerSet = true;
      }
      return everyReplyScope([])(call);
    });
    expect(ownerSet).toBe(true);
    // The version publishes the rule's return to active, with the owner's profile, not intake's.
    expect(second).toMatchObject({
      status: "applied",
      ruleId,
      enforcement: { status: "not_placed", reasonIds: ["rule_changed"] },
    });
    await withStore(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      expect((await readKnowledgeRuleProfile(storage, ledger, ruleId)).enforcement).toMatchObject({
        by: "owner",
        points: [{ point: "turn_words", check: "The owner's own check." }],
      });
      expect(
        (await readDeliverableKnowledgeRules(storage, root)).rules.find(
          (rule) => rule.ruleId === ruleId,
        ),
      ).toMatchObject({ state: "active" });
    });
  });

  it("marks a rule whose scope intake could not place, so the resident places it outside the share (ADR-0733)", async () => {
    const root = await clone();
    await migrate(root);
    const result = await intake(root, () => async () => ({ status: "failed" }));
    expect(result).toMatchObject({ status: "applied", scope: { status: "not_placed" } });
    const hash = await withStore(
      root,
      async (storage) => readKnowledgeStore(storage).items.get(result.ruleId)!.contentHash,
    );
    expect((await readKnowledgeRuleScopeState(root)).placements[result.ruleId]).toEqual({
      contentHash: hash,
      calls: 0,
    });
  });

  it("applies the rule when its placement mark cannot be written, and keeps that failure (pli_3f687473)", async () => {
    const root = await clone();
    await migrate(root);
    // The mark is written under a lock file; a folder in its place stops the write.
    await mkdir(resolve(root, ".lervo/state/knowledge/rule-scope-attempts.json.lock"), {
      recursive: true,
    });
    const result = await intake(root, () => async () => ({ status: "failed" }));
    expect(result).toMatchObject({ status: "applied", scope: { status: "not_placed" } });
    const failures = await readOwnerTurnStepFailures(root);
    expect(failures).toMatchObject({
      status: "read",
      failures: [{ step: "placement_mark", failures: 1 }],
    });
  });

  it("says that a placement mark's failure could not be kept either (pli_3f687473)", async () => {
    const root = await clone();
    await migrate(root);
    for (const name of ["rule-scope-attempts.json.lock", "owner-turn-steps.json"])
      await mkdir(resolve(root, ".lervo/state/knowledge", name), { recursive: true });
    const result = await intake(root, () => async () => ({ status: "failed" }));
    expect(result).toMatchObject({ status: "applied", reasonIds: ["placement_mark_unkept"] });
  });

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

  it("reactivates a dormant rule the owner restates in the same words from the same sources, each time it went dormant (pli_6b411deb)", async () => {
    const root = await clone();
    await migrate(root);
    const first = await intake(root);
    expect(first.status).toBe("applied");
    const { ruleId } = first;
    const sleep = () =>
      withStore(root, (storage) =>
        changeKnowledgeRule(storage, {
          ruleId,
          request: {
            kind: "state",
            toState: "dormant",
            reason: "scope_unmatched",
            by: "lervo",
            evidenceRefs: ["evt_lastmatch01"],
          },
        }),
      );
    const reactivations = () =>
      withStore(root, async (storage) =>
        storage.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
          .map((event) => event.payload as { ruleId: string; toState: string; by: string })
          .filter((payload) => payload.ruleId === ruleId && payload.toState === "active")
          .map(({ by }) => by),
      );
    const state = () =>
      withStore(
        root,
        async (storage) =>
          (await readDeliverableKnowledgeRules(storage, root)).rules.find(
            (rule) => rule.ruleId === ruleId,
          )?.state,
      );
    // Nothing in the checkout changes between the statements, so each plans from the same
    // sources; only the rule's state in the store differs, and the statement is a new one.
    await sleep();
    expect(await intake(root)).toMatchObject({ status: "applied", ruleId });
    expect(await state()).toBe("active");
    expect(await reactivations()).toEqual(["owner", "owner"]);
    // Dormant again with the same profile as before: the next statement is new too.
    await sleep();
    expect(await intake(root)).toMatchObject({ status: "applied", ruleId });
    expect(await state()).toBe("active");
    expect(await reactivations()).toEqual(["owner", "owner", "owner"]);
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

  it("returns a skill to the repository when a restore is recorded just before its store write", async () => {
    const root = await clone();
    await migrate(root);
    const { storage, context, state, candidate } = await practice(root);
    const knowledge = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    // The clock is read after the route and before the write, so the restore lands between them.
    const restored = {
      ...context,
      now: () => {
        recordRestored(knowledge);
        return new Date("2026-12-01T10:00:00.000Z");
      },
    } as unknown as InstructionCaptureContext;
    const skill = {
      name: "review-before-merge",
      path: ".agents/skills/review-before-merge/SKILL.md",
      versionHash: sha256(draft),
      candidateId: "kpractice_1",
      commit: "",
      exposedAt: null,
      reevaluatedAt: null,
    };
    try {
      expect(
        await materializePracticeByRoute(restored, state, candidate, { name: skill.name, draft }),
      ).toBe(false);
      expect(candidate.state).toBe("reviewed_accepted");
      expect((await listKnowledgeSkills(knowledge)).skills).toEqual([]);
    } finally {
      await knowledge.close();
      await storage.close();
    }
  });

  it("returns a skill's removal to the repository when a restore is recorded just before it", async () => {
    const root = await clone();
    await migrate(root);
    const { storage, context, state, candidate } = await practice(root);
    const knowledge = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    const skill = {
      name: "review-before-merge",
      path: ".agents/skills/review-before-merge/SKILL.md",
      versionHash: sha256(draft),
      candidateId: "kpractice_1",
      commit: "",
      exposedAt: null,
      reevaluatedAt: null,
    };
    try {
      await materializePracticeByRoute(context, state, candidate, { name: skill.name, draft });
      state.generated.push(skill);
      const restored = {
        ...context,
        now: () => {
          recordRestored(knowledge);
          return new Date("2026-12-01T10:00:00.000Z");
        },
      } as unknown as InstructionCaptureContext;
      expect(await retirePracticeByRoute(restored, state, skill)).toBe(false);
      expect(state.generated).toEqual([skill]);
      expect(readKnowledgeStore(knowledge).items.has(knowledgeSkillItemId(skill.name))).toBe(true);
    } finally {
      await knowledge.close();
      await storage.close();
    }
  });

  it("leaves a freshness change verified in the checkout under store authority", async () => {
    // Under store authority freshness runs in the convergence view, and harvest proposes its
    // change; the checkout itself is never written, and no proposal comes from it.
    const root = await clone();
    await migrate(root);
    const storage = await openProjectStorage(root);
    try {
      const candidate = {
        candidateId: `kfresh_${"0".repeat(22)}aa`,
        documentPath: "docs/guide.md",
        state: "verified",
      } as unknown as DocumentFreshnessCandidateV1;
      expect(
        await routeVerifiedFreshness(
          { storage, now: () => new Date("2026-12-01T10:00:00.000Z") },
          candidate,
        ),
      ).toBe(candidate);
      await withStore(root, async (store) => {
        expect(await readDocumentProposals(store, readKnowledgeStore(store))).toEqual([]);
      });
      expect(await exists(resolve(root, "docs/guide.md"))).toBe(false);
    } finally {
      await storage.close();
    }
  });

  it("runs no convergence before the move, nor under a writer that cannot store its results", async () => {
    const root = await clone();
    const storage = await openProjectStorage(root);
    try {
      let runs = 0;
      const run = async () => {
        runs += 1;
        return { state: "idle" } as never;
      };
      // ADR-0708: a repository that has not moved gets no stage, so Lervo commits nothing there.
      await runConvergenceByWriteRoute(storage, run);
      expect(runs).toBe(0);
      // Writer 20 can write the store but not convergence results, which take schema 21.
      await migrate(root);
      await runConvergenceByWriteRoute(storage, run);
      expect(runs).toBe(0);
    } finally {
      await storage.close();
    }
    const outstanding = { state: "retry_scheduled", reason: "x", outstanding: 2 } as never;
    expect(convergenceWaitingStatus(outstanding, { route: "repository" })).toMatchObject({
      state: "waiting_authority",
      reason: "knowledge_store_migration_pending",
      outstanding: 2,
    });
    expect(convergenceWaitingStatus(outstanding, { route: "store" })).toMatchObject({
      state: "waiting_authority",
      reason: "knowledge_writer_upgrade_pending",
      outstanding: 2,
    });
    expect(
      convergenceWaitingStatus(outstanding, {
        route: "held",
        reason: "knowledge_writer_upgrade_pending",
        writableEventSchemaVersion: 19,
      }),
    ).toMatchObject({ state: "waiting_authority", reason: "knowledge_writer_upgrade_pending" });
    // A store it could not read leaves the route unknown, so convergence does not guess.
    expect(convergenceWaitingStatus(outstanding, null)).toMatchObject({
      reason: "knowledge_store_unreadable",
    });
    const idle = { state: "idle", reason: null } as never;
    expect(convergenceWaitingStatus(idle, { route: "store" })).toBe(idle);
  });
});
