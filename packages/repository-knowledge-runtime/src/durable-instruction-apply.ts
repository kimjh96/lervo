import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  applyDurableInstructionPlan,
  canonicalJson,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  inspectDurableInstructionCatalog,
  loadDurableInstructionCandidate,
  loadRepositoryKnowledgePolicy,
  scanConfiguredRepositoryKnowledge,
  sha256,
  withDurableInstructionCandidateLock,
  type DurableInstructionCandidateInspection,
  type DurableInstructionPlan,
  type KnowledgeRuleEnforcement,
} from "@lervo/repository-knowledge";

import { instructionCandidateApplyDigest } from "./instruction-candidate-apply-digest.js";

import { checkoutOnBaseBranch, repositoryCommittable } from "./checkout-base-branch.js";
import {
  appliedInstructionCandidateCommitted,
  commitAppliedInstructionCandidate,
  instructionCandidateApplyAuthority,
  type InstructionCandidateApplyAuthority,
  restoreUncommittedRuleDeletions,
} from "./instruction-candidate-apply-authority.js";
import { collectLocalKnowledgeSources } from "./knowledge-supplemental-sources.js";
import { applyCandidateByRoute } from "./durable-instruction-store-apply.js";
import { settleIfStopped } from "./durable-instruction-restatement-stop.js";
import type { KnowledgeRuleScopeWrite } from "./knowledge-rule-scope-write.js";
import {
  resolveAppliedCandidate,
  type AppliedDurableInstruction,
} from "./durable-instruction-resolution.js";
import { noteLocked, withOwnerRuleWatchLock } from "./owner-rule-restore.js";

export type { AppliedDurableInstruction } from "./durable-instruction-resolution.js";

export { LERVO_INSTRUCTION_SETTLER } from "./instruction-candidate-apply-digest.js";

/** ADR-0610: the checkout is off its base branch, so the stored candidate waits for it. */
export class InstructionApplyNotOnBaseError extends Error {
  readonly code = "repository_not_on_base";
  constructor() {
    super(
      "This checkout is not on its base branch, so the rule stays stored and Lervo applies it once the checkout is back on that branch.",
    );
    this.name = "InstructionApplyNotOnBaseError";
  }
}

export class InstructionApplyOwnerElsewhereError extends Error {
  readonly code = "convergence_owner_elsewhere";

  constructor(
    readonly reason: string,
    readonly holderLabel: string | null,
  ) {
    super(
      `This host does not own knowledge convergence (${reason}${holderLabel === null ? "" : `, held by ${holderLabel}`}). The rule stays stored, and the knowledge resident applies it here once this host owns convergence again.`,
    );
    this.name = "InstructionApplyOwnerElsewhereError";
  }
}

/** A Hub owner applied the rule file but could not commit it yet; the candidate stays for retry. */
export class InstructionCommitPendingError extends Error {
  readonly code = "knowledge_output_commit_pending";

  constructor() {
    super("The applied owner rule is not committed yet; the candidate stays for the next attempt.");
    this.name = "InstructionCommitPendingError";
  }
}

/**
 * ADR-0545: a Hub owner settles a candidate only once its rule commit exists, so other hosts never
 * drop a candidate whose rule cannot reach them through Git. A retry reuses an earlier commit.
 */
async function settleAppliedCandidate(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  replacedPaths: readonly string[];
  heldPaths: readonly string[];
  authority: InstructionCandidateApplyAuthority;
  now: Date;
}): Promise<string | null> {
  let commitHash: string | null = null;
  // ADR-0610: a single host commits the rule too, so it never stays an uncommitted change; outside
  // Git, or before the first commit, there is nothing to commit and the file is the undo.
  if (
    input.authority.status === "owner" ||
    (input.authority.status === "single_host" &&
      (await repositoryCommittable(input.repositoryRoot)))
  ) {
    // The commit and its note in the watch are one step a concurrent check never splits.
    commitHash = await withOwnerRuleWatchLock(input.repositoryRoot, async () => {
      const committed = await commitAppliedInstructionCandidate({
        repositoryRoot: input.repositoryRoot,
        targetPath: input.candidate.targetPath,
        replacedPaths: input.replacedPaths,
        heldPaths: input.heldPaths,
        candidateId: input.candidate.candidateId,
      });
      if (
        committed === null &&
        !(await appliedInstructionCandidateCommitted({
          repositoryRoot: input.repositoryRoot,
          targetPath: input.candidate.targetPath,
          replacedPaths: input.replacedPaths,
        }))
      )
        throw new InstructionCommitPendingError();
      await noteLocked(input.repositoryRoot, [input.candidate.targetPath, ...input.replacedPaths]);
      return committed;
    });
  }
  await resolveAppliedCandidate(input);
  return commitHash;
}

const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/rule_[a-f0-9]{24}\.md$/u;

/**
 * Whether the candidate may delete `path`: it declares the replace operation and its text names
 * the rule, or it restates that rule, as when it was planned (issue #830, ADR-0938).
 */
function namesReplacement(candidate: DurableInstructionCandidateInspection, path: string): boolean {
  const { instruction } = candidate;
  if (instruction.operation !== "replace") return false;
  if (candidate.restates === path) return true;
  const text = [instruction.title, instruction.statement, ...instruction.exceptions].join("\n");
  return text.includes(path.slice(path.lastIndexOf("/") + 1, -".md".length));
}

/** The generated rules the candidate lists as replaced, split by whether it may delete each. */
function listedReplacements(candidate: DurableInstructionCandidateInspection) {
  const listed = (candidate.instruction.replaces ?? []).filter(
    (path) => GENERATED_RULE_PATH.test(path) && path !== candidate.targetPath,
  );
  return {
    named: listed.filter((path) => namesReplacement(candidate, path)),
    unnamed: listed.filter((path) => !namesReplacement(candidate, path)),
  };
}

/** Generated rules the candidate named as replaced that a prior apply already deleted. */
async function deletedReplacements(
  root: string,
  candidate: DurableInstructionCandidateInspection,
): Promise<string[]> {
  const deleted: string[] = [];
  for (const path of listedReplacements(candidate).named) {
    const present = await access(resolve(root, path)).then(
      () => true,
      () => false,
    );
    if (!present) deleted.push(path);
  }
  return deleted;
}

function recordAppliedEvent(input: {
  storage: ProjectStorage;
  plan: DurableInstructionPlan;
  candidate: DurableInstructionCandidateInspection;
  applyDigest: string;
  policyHash: string;
  beforeRegistryDigest: string;
  afterRegistryDigest: string;
  appliedAt: string;
}): void {
  const identity = randomUUID().replaceAll("-", "");
  const ruleAction = input.plan.operations[0]?.action;
  input.storage.events.append({
    eventId: `evt_${identity}`,
    projectId: input.candidate.projectId,
    runId: `run_${identity}`,
    sessionId: `ses_${identity}`,
    type: "knowledge.materialization.applied",
    occurredAt: input.appliedAt,
    actor: { kind: "system" },
    schemaVersion: 1,
    policyVersion: input.policyHash,
    payload: {
      operation: "durable_instruction_intake",
      planId: input.plan.planId,
      sourceSnapshotId: input.candidate.sourceSnapshotId,
      policyHash: input.policyHash,
      compilerId: "lervo.durable-instruction",
      compilerVersion: "2",
      approvalDigest: input.applyDigest,
      coverage: "full",
      bundleIds: [],
      createdConceptIds: [],
      updatedConceptIds: [],
      deprecatedConceptIds: [],
      conceptListTruncated: false,
      resultArtifactId: null,
      resultArtifactHash: null,
      createdCount: ruleAction === "create" ? 1 : 0,
      updatedCount: ruleAction === "update" ? 1 : 0,
      unchangedCount: ruleAction === "unchanged" ? 1 : 0,
      deletedCount: input.plan.replacedPaths.length,
      beforeRegistryDigest: input.beforeRegistryDigest,
      afterRegistryDigest: input.afterRegistryDigest,
      validationReportId: null,
      validationReportHash: null,
      appliedAt: input.appliedAt,
    },
  });
}

/**
 * ADR-0561: applies one stored candidate without any owner review. Candidates are stored only
 * after their fidelity or cross-check passed, so applying needs no further judgment. The plan is
 * rebuilt against current bytes: a rule stored since then makes it `current`, and an older rule
 * it replaces is deleted in the same transaction. The commit or the generated file is the undo.
 */
export async function applyDurableInstructionCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
  now: Date;
  /** The scope intake derived for the rule's text, stored with it when the store holds the rules. */
  scope?: KnowledgeRuleScopeWrite;
  /** The enforcement profile intake derived for the text, stored with it the same way (ADR-0743). */
  enforcement?: KnowledgeRuleEnforcement;
}): Promise<AppliedDurableInstruction> {
  // #834: a withdrawal of this candidate waits for the apply, from load to settle, and vice versa.
  return withDurableInstructionCandidateLock(input.repositoryRoot, input.candidateId, () =>
    applyLockedCandidate(input),
  );
}

async function applyLockedCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
  now: Date;
  scope?: KnowledgeRuleScopeWrite;
  enforcement?: KnowledgeRuleEnforcement;
}): Promise<AppliedDurableInstruction> {
  const candidate = await loadDurableInstructionCandidate(input);
  const authority = await instructionCandidateApplyAuthority(input.repositoryRoot);
  if (authority.status === "owner_elsewhere")
    throw new InstructionApplyOwnerElsewhereError(authority.reason, authority.holderLabel);
  const routed = await applyCandidateByRoute(input, candidate);
  if (routed !== null) return routed;
  if (!(await checkoutOnBaseBranch(input.repositoryRoot)).onBase)
    throw new InstructionApplyNotOnBaseError();
  const storage = await openProjectStorage(input.repositoryRoot);
  try {
    if (storage.manifest.projectId !== candidate.projectId)
      throw new Error("The durable-instruction candidate belongs to another project.");
    const applyDigest = instructionCandidateApplyDigest(candidate);
    const result = (
      status: AppliedDurableInstruction["status"],
      planId: string,
      replacedPaths: string[],
      heldReplacementPaths: string[],
      appliedAt: string,
      commitHash: string | null,
    ): AppliedDurableInstruction => ({
      schemaVersion: 1,
      status,
      candidateId: candidate.candidateId,
      planId,
      ruleId: candidate.ruleId,
      targetPath: candidate.targetPath,
      replacedPaths,
      heldReplacementPaths,
      appliedAt,
      commitHash,
    });
    const priorEvent = storage.events
      .list()
      .find(
        (event) =>
          event.type === "knowledge.materialization.applied" &&
          event.payload.approvalDigest === applyDigest,
      );
    const plan = await createDurableInstructionPlan({
      repositoryRoot: input.repositoryRoot,
      projectId: candidate.projectId,
      requestDigest: candidate.requestDigest,
      resolverResultDigest: candidate.resolverResultDigest,
      instruction: candidate.instruction,
      ...(candidate.restates === undefined ? {} : { restates: candidate.restates }),
    });
    if (plan.ruleId !== candidate.ruleId || plan.targetPath !== candidate.targetPath)
      throw new Error("The durable-instruction candidate no longer plans the same rule.");
    if (priorEvent !== undefined || plan.status === "current") {
      // A prior apply wrote the rule (and may not have committed it yet), or the same rule is
      // already stored: settle without writing again.
      const replacedPaths =
        priorEvent === undefined ? [] : await deletedReplacements(input.repositoryRoot, candidate);
      // An apply from before issue #830 may have deleted a rule it did not name, uncommitted.
      const restored =
        priorEvent === undefined
          ? []
          : await restoreUncommittedRuleDeletions(
              input.repositoryRoot,
              listedReplacements(candidate).unnamed,
            );
      const heldPaths = [...new Set([...plan.heldReplacementPaths, ...restored])].sort();
      const commitHash = await settleAppliedCandidate({
        repositoryRoot: input.repositoryRoot,
        candidate,
        replacedPaths,
        heldPaths,
        authority,
        now: input.now,
      });
      return result(
        "current",
        plan.planId,
        replacedPaths,
        heldPaths,
        priorEvent?.occurredAt ?? input.now.toISOString(),
        commitHash,
      );
    }
    if (plan.status !== "ready")
      throw new Error("The durable-instruction materialization plan is stale.");
    const { repositoryRoot, now } = input;
    const stopped = await settleIfStopped({ repositoryRoot, candidate, plan, now });
    if (stopped !== null) return stopped;
    const catalog = inspectDurableInstructionCatalog(
      await scanConfiguredRepositoryKnowledge(input.repositoryRoot, {
        supplementalSources: await collectLocalKnowledgeSources(input.repositoryRoot),
      }),
    );
    const entries = catalog.semanticCatalog.canonicalInstructions.entries;
    const policy = await loadRepositoryKnowledgePolicy(input.repositoryRoot);
    const policyHash = sha256(canonicalJson(policy));
    const appliedAt = input.now.toISOString();
    await applyDurableInstructionPlan({
      plan,
      receipt: null,
      recordApplied: () =>
        recordAppliedEvent({
          storage,
          plan,
          candidate,
          applyDigest,
          policyHash,
          beforeRegistryDigest: durableInstructionCatalogDigest(entries),
          afterRegistryDigest: durableInstructionCatalogDigest([
            ...entries.filter(
              (entry) =>
                entry.path !== candidate.targetPath && !plan.replacedPaths.includes(entry.path),
            ),
            { path: candidate.targetPath, contentHash: plan.operations[0]!.desiredHash },
          ]),
          appliedAt,
        }),
    });
    // A Hub-coordinated owner commits the rule so publication and the replica reach every host.
    const commitHash = await settleAppliedCandidate({
      repositoryRoot: input.repositoryRoot,
      candidate,
      replacedPaths: plan.replacedPaths,
      heldPaths: plan.heldReplacementPaths,
      authority,
      now: input.now,
    });
    return result(
      "applied",
      plan.planId,
      plan.replacedPaths,
      plan.heldReplacementPaths,
      appliedAt,
      commitHash,
    );
  } finally {
    await storage.close();
  }
}
