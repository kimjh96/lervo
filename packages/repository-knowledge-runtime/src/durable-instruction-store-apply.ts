// Intake's owner writer once a project's owner rules are in the knowledge store (ADR-0687, rollout
// step 4). The candidate is planned against the store's rules, not the checkout's files, and
// published as one store version with the rule's profile and its lifecycle events. Nothing is
// written to the repository, so the checkout's branch does not matter.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  createDurableInstructionPlan,
  generatedRulePath,
  sha256,
  type DurableInstructionCandidateInspection,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleHeldKept,
  type KnowledgeRuleReturnedPart,
} from "@lervo/repository-knowledge";

import {
  resolveAppliedCandidate,
  type AppliedDurableInstruction,
} from "./durable-instruction-resolution.js";
import {
  restatementStop,
  settleStoppedRestatement,
  type StoppedRestatement,
} from "./durable-instruction-restatement-stop.js";
import { writeOwnerKnowledgeRule } from "./knowledge-owner-writes.js";
import { markKnowledgeRuleTextForPlacement } from "./knowledge-rule-scope-attempts.js";
import { runOwnerTurnStep, type OwnerRuleApplyReport } from "./owner-turn-step-failures.js";
import type { KnowledgeRuleScopeWrite } from "./knowledge-rule-scope-write.js";
import {
  generatedRuleIdOf,
  storeInstructionPlanning,
  storePlanReaders,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
import {
  knowledgeHeldAsFiles,
  knowledgeOwnerWriteRoute,
  KnowledgeWriterUpgradePendingError,
  withKnowledgeStoreAt,
} from "./knowledge-write-route.js";

/** A restatement the store's rules no longer allow (ADR-0938); nothing was written. */
export interface StoppedDurableInstruction {
  status: "stopped";
  planId: string;
  stop: StoppedRestatement;
  store: StoreInstructionPlanning;
}

export interface StoredDurableInstruction {
  status: "applied" | "current";
  planId: string;
  /** The rule paths whose rules this statement superseded in the store. */
  replacedPaths: string[];
  /** The rules that stay in force with some sentences replaced by this statement. */
  partlyReplacedPaths: string[];
  heldReplacementPaths: string[];
  /** Each rule in `heldReplacementPaths` with why it stays, as the rule's profile records (ADR-0782). */
  heldReplacementKept: KnowledgeRuleHeldKept[];
  /** Sentences of older rules that hold again beside this one (ADR-1063). */
  returnedParts: KnowledgeRuleReturnedPart[];
  /** Whether the version carried the scope intake derived, which holds only for the same text. */
  scopePlaced: boolean;
  /** The scope was left out because it was taken back while intake derived it. */
  scopeTakenBack: boolean;
  /** Whether the version carried the enforcement profile intake derived for the same text. */
  enforcementPlaced: boolean;
  /** Why the outcome of the rule's placement mark could not be kept; absent when it was. */
  placementMarkUnkept?: string;
}

/**
 * Applies one candidate where the knowledge route says. `null` means the repository still holds
 * the owner rules, so the caller writes its file as before. A checkout whose event writer cannot
 * write the store throws `knowledge_writer_upgrade_pending`, and the candidate stays queued.
 */
export async function applyDurableInstructionByRoute(input: {
  storage: KnowledgeStoreStorage;
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  now: Date;
  /** The scope intake derived for the rule's text (ADR-0732). */
  scope?: KnowledgeRuleScopeWrite;
  /** The enforcement profile intake derived for the rule's text (ADR-0743). */
  enforcement?: KnowledgeRuleEnforcement;
}): Promise<StoredDurableInstruction | StoppedDurableInstruction | null> {
  const route = knowledgeOwnerWriteRoute(input.storage);
  if (knowledgeHeldAsFiles(route)) return null;
  if (route.route === "held")
    throw new KnowledgeWriterUpgradePendingError(route.writableEventSchemaVersion);
  const { candidate } = input;
  if (input.storage.manifest.projectId !== candidate.projectId)
    throw new Error("The durable-instruction candidate belongs to another project.");
  // Planned against the store's rules: a restated inactive rule plans as ready, and a dormant
  // rule the statement names is superseded.
  const store = (await storeInstructionPlanning(input.storage))!;
  const plan = await createDurableInstructionPlan({
    repositoryRoot: input.repositoryRoot,
    projectId: candidate.projectId,
    requestDigest: candidate.requestDigest,
    resolverResultDigest: candidate.resolverResultDigest,
    instruction: candidate.instruction,
    ...storePlanReaders(store, candidate.restates === undefined ? "said_now" : "said_before"),
    ...(candidate.restates === undefined ? {} : { restates: candidate.restates }),
  });
  const rule = plan.operations[0];
  if (
    plan.ruleId !== candidate.ruleId ||
    plan.targetPath !== candidate.targetPath ||
    (plan.status !== "ready" && plan.status !== "current") ||
    rule === undefined ||
    !("content" in rule) ||
    typeof rule.content !== "string"
  )
    throw new Error("The durable-instruction materialization plan is stale.");
  const { repositoryRoot } = input;
  const stop = await restatementStop({ repositoryRoot, candidate, plan, store });
  if (stop !== null) return { status: "stopped", planId: plan.planId, stop, store };
  const restatesRuleId = generatedRuleIdOf(candidate.restates ?? "");
  // Even the same text stated again publishes when it changes the rule's state, as when the
  // owner names a dormant rule.
  const decision = await writeOwnerKnowledgeRule(input.storage, {
    statementId: candidate.candidateId,
    ruleId: candidate.ruleId,
    text: rule.content,
    supersedes: plan.replacedPaths.map((path) => generatedRuleIdOf(path)!),
    // Written only while the plan above still holds: the rules can change before the write.
    ...(restatesRuleId === undefined ? {} : { restates: restatesRuleId }),
    // Held rules the conflict check judged before the candidate was stored (rule lifecycle).
    ...(candidate.checkedSupersedes === undefined
      ? {}
      : { checkedSupersedes: candidate.checkedSupersedes }),
    ...(candidate.checkedReplacedParts === undefined
      ? {}
      : { checkedReplacedParts: candidate.checkedReplacedParts }),
    // The rules it holds now, and why the check kept each; the version records each left in force.
    held: {
      ruleIds: plan.heldReplacementPaths.flatMap((path) => generatedRuleIdOf(path) ?? []),
      checkedKept: candidate.checkedKept ?? [],
    },
    // A restore recorded since the route was read: the candidate stays queued for its rule file.
    whileStoreAuthority: true,
    now: input.now,
    ...(input.scope === undefined ? {} : { scope: input.scope }),
    ...(input.enforcement === undefined ? {} : { enforcement: input.enforcement }),
  });
  const contentHash = sha256(new TextEncoder().encode(rule.content));
  const scopePlaced =
    input.scope?.derivation.basedOn === contentHash &&
    decision.outcome === "publish" &&
    !decision.scopeTakenBack;
  // ADR-0733: a statement applied without its scope is placed outside the foreground share.
  // The rule is in force either way: a mark that could not be written leaves it to the share, and
  // the attention report names the failure until a later mark is written.
  const mark: OwnerRuleApplyReport = {};
  if (decision.outcome === "publish" && !scopePlaced)
    await runOwnerTurnStep({
      root: () => input.repositoryRoot,
      step: "placement_mark",
      now: input.now,
      run: () =>
        markKnowledgeRuleTextForPlacement(input.repositoryRoot, candidate.ruleId, contentHash),
      unkept: (why) => {
        mark.placementMarkUnkept = why;
      },
    });
  return {
    status: decision.outcome === "publish" ? "applied" : "current",
    planId: plan.planId,
    // By rule ID, since the check also judges rules the plan does not hold (ADR-1063).
    replacedPaths: [
      ...new Set([
        ...plan.replacedPaths,
        ...decision.checkedSupersededRuleIds.map(generatedRulePath),
      ]),
    ].sort(),
    partlyReplacedPaths: decision.partlyReplacedRuleIds.map(generatedRulePath),
    heldReplacementPaths: decision.heldKept.map((kept) => generatedRulePath(kept.ruleId)),
    heldReplacementKept: decision.heldKept,
    returnedParts: decision.returnedParts,
    scopePlaced,
    scopeTakenBack: decision.scopeTakenBack,
    enforcementPlaced: decision.enforcementCarried,
    ...mark,
  };
}

/**
 * Applies a candidate to the store and settles it without a commit while the store holds the
 * owner rules; `null` while the repository holds them, so the caller writes the rule file.
 */
export async function applyCandidateByRoute(
  input: {
    repositoryRoot: string;
    now: Date;
    scope?: KnowledgeRuleScopeWrite;
    enforcement?: KnowledgeRuleEnforcement;
  },
  candidate: DurableInstructionCandidateInspection,
): Promise<AppliedDurableInstruction | null> {
  const stored = await withKnowledgeStoreAt(input.repositoryRoot, (storage) =>
    applyDurableInstructionByRoute({ storage, ...input, candidate }),
  );
  if (stored === null) return null;
  if (stored.status === "stopped")
    return settleStoppedRestatement({
      repositoryRoot: input.repositoryRoot,
      candidate,
      planId: stored.planId,
      stop: stored.stop,
      store: stored.store,
      now: input.now,
    });
  await resolveAppliedCandidate({
    repositoryRoot: input.repositoryRoot,
    candidate,
    replacedPaths: stored.replacedPaths,
  });
  return {
    schemaVersion: 1,
    status: stored.status,
    candidateId: candidate.candidateId,
    planId: stored.planId,
    ruleId: candidate.ruleId,
    targetPath: candidate.targetPath,
    replacedPaths: stored.replacedPaths,
    partlyReplacedPaths: stored.partlyReplacedPaths,
    heldReplacementPaths: stored.heldReplacementPaths,
    heldReplacementKept: stored.heldReplacementKept,
    returnedParts: stored.returnedParts,
    appliedAt: input.now.toISOString(),
    commitHash: null,
    scopePlaced: stored.scopePlaced,
    scopeTakenBack: stored.scopeTakenBack,
    enforcementPlaced: stored.enforcementPlaced,
    ...(stored.placementMarkUnkept === undefined
      ? {}
      : { placementMarkUnkept: stored.placementMarkUnkept }),
  };
}
