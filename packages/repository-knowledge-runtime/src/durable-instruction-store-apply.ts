// Intake's owner writer once a project's owner rules are in the knowledge store (ADR-0687, rollout
// step 4). The candidate is planned against the store's rules, not the checkout's files, and
// published as one store version with the rule's profile and its lifecycle events. Nothing is
// written to the repository, so the checkout's branch does not matter.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  createDurableInstructionPlan,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

import {
  resolveAppliedCandidate,
  type AppliedDurableInstruction,
} from "./durable-instruction-resolution.js";
import { writeOwnerKnowledgeRule } from "./knowledge-owner-writes.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import {
  knowledgeOwnerWriteRoute,
  KnowledgeWriterUpgradePendingError,
  withKnowledgeStoreAt,
} from "./knowledge-write-route.js";

const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;

export interface StoredDurableInstruction {
  status: "applied" | "current";
  planId: string;
  /** The rule paths whose rules this statement superseded in the store. */
  replacedPaths: string[];
  heldReplacementPaths: string[];
}

/** Reads a generated rule's text from the store by its former repository path. */
function storeRuleReader(storage: KnowledgeStoreStorage) {
  const ledger = readKnowledgeStore(storage);
  return async (path: string): Promise<string | null> => {
    const ruleId = GENERATED_RULE_PATH.exec(path)?.[1];
    const item = ruleId === undefined ? undefined : ledger.items.get(ruleId);
    if (item?.kind !== "owner_rule") return null;
    return new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash));
  };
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
}): Promise<StoredDurableInstruction | null> {
  const route = knowledgeOwnerWriteRoute(input.storage);
  if (route.route === "repository") return null;
  if (route.route === "held")
    throw new KnowledgeWriterUpgradePendingError(route.writableEventSchemaVersion);
  const { candidate } = input;
  if (input.storage.manifest.projectId !== candidate.projectId)
    throw new Error("The durable-instruction candidate belongs to another project.");
  const plan = await createDurableInstructionPlan({
    repositoryRoot: input.repositoryRoot,
    projectId: candidate.projectId,
    requestDigest: candidate.requestDigest,
    resolverResultDigest: candidate.resolverResultDigest,
    instruction: candidate.instruction,
    readRule: storeRuleReader(input.storage),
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
  // Even the same text stated again publishes when it changes the rule's state, as when the
  // owner names a dormant rule.
  const decision = await writeOwnerKnowledgeRule(input.storage, {
    statementId: candidate.candidateId,
    ruleId: candidate.ruleId,
    text: rule.content,
    supersedes: plan.replacedPaths.map((path) => GENERATED_RULE_PATH.exec(path)![1]!),
    now: input.now,
  });
  return {
    status: decision.outcome === "publish" ? "applied" : "current",
    planId: plan.planId,
    replacedPaths: plan.replacedPaths,
    heldReplacementPaths: plan.heldReplacementPaths,
  };
}

/**
 * Applies a candidate to the store and settles it without a commit while the store holds the
 * owner rules; `null` while the repository holds them, so the caller writes the rule file.
 */
export async function applyCandidateByRoute(
  input: { repositoryRoot: string; now: Date },
  candidate: DurableInstructionCandidateInspection,
): Promise<AppliedDurableInstruction | null> {
  const stored = await withKnowledgeStoreAt(input.repositoryRoot, (storage) =>
    applyDurableInstructionByRoute({ storage, ...input, candidate }),
  );
  if (stored === null) return null;
  await resolveAppliedCandidate({ ...input, candidate });
  return {
    schemaVersion: 1,
    status: stored.status,
    candidateId: candidate.candidateId,
    planId: stored.planId,
    ruleId: candidate.ruleId,
    targetPath: candidate.targetPath,
    replacedPaths: stored.replacedPaths,
    heldReplacementPaths: stored.heldReplacementPaths,
    appliedAt: input.now.toISOString(),
    commitHash: null,
  };
}
