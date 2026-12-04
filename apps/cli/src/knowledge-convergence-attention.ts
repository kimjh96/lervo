import type {
  KnowledgeConvergenceContinuityAttentionItemV1,
  KnowledgeConvergenceOwnerAttentionItemV1,
  KnowledgePublicationAttentionItemV1,
  OperatingAttentionItemV1,
} from "@lervo/application-contract";
import {
  defaultConvergenceContinuityPolicyPath,
  inspectConvergenceContinuity,
  readConvergenceOwnerFence,
  readConvergenceOwnerHost,
  readKnowledgeSupersessionLedger,
  readLocalBaseRecord,
  type LocalBaseRecord,
} from "@lervo/repository-knowledge-runtime";

import {
  convergenceOwnerRemediation,
  type ConvergenceOwnerHubScope,
} from "./knowledge-convergence-owner-remediation.js";
import { readConvergenceStageHoldDebt } from "./convergence-stage-hold-debt.js";
import { continuityAttentionItems } from "./knowledge-continuity-attention.js";
import { localBaseAttentionItems } from "./local-base-attention.js";

/** ADR-0466 private state the attention projection reads; absent files mean nothing to report. */
export interface KnowledgeConvergenceAttentionInput {
  owner: Awaited<ReturnType<typeof readConvergenceOwnerFence>>;
  /** Superseded knowledge commits this checkout could not drop; absent means none. */
  supersession?: Awaited<ReturnType<typeof readKnowledgeSupersessionLedger>>;
  /** The Hub scope an ownership remediation names; absent or null outside hub mode. */
  hubScope?: ConvergenceOwnerHubScope | null;
  /** ADR-0469 continuity findings of this checkout; absent means none were inspected. */
  continuity?: Awaited<ReturnType<typeof inspectConvergenceContinuity>> | null;
  /** Convergence stages a conversation has held for more than a day; absent means none. */
  stageHolds?: readonly KnowledgeConvergenceContinuityAttentionItemV1[];
  /** ADR-0704: the base branch record the resident keeps; absent means nothing to report. */
  localBase?: LocalBaseRecord;
}

/** Reads the Hub destination of a Hub-mode host; any other host has no Hub scope. */
async function readConvergenceOwnerHubScope(
  root: string,
  projectId: string,
): Promise<ConvergenceOwnerHubScope | null> {
  const host = await readConvergenceOwnerHost(root).catch(() => null);
  return host?.config.coordination.mode === "hub"
    ? { projectId, destinationId: host.config.coordination.hub.destinationId }
    : null;
}

export async function readKnowledgeConvergenceAttention(
  root: string,
  projectId: string,
): Promise<KnowledgeConvergenceAttentionInput> {
  const [owner, hubScope, supersession, continuity, stageHolds, localBase] = await Promise.all([
    readConvergenceOwnerFence(root),
    readConvergenceOwnerHubScope(root, projectId),
    readKnowledgeSupersessionLedger(root),
    inspectConvergenceContinuity({
      repositoryRoot: root,
      policyPath: defaultConvergenceContinuityPolicyPath(),
    }).catch(() => null),
    readConvergenceStageHoldDebt(root).catch(() => []),
    readLocalBaseRecord(root),
  ]);
  return {
    owner,
    hubScope,
    supersession,
    continuity,
    stageHolds,
    localBase,
  };
}

/** Why superseded knowledge commits stayed on the branch; the replica cycle retries each. */
const SUPERSESSION_HELD_INSTRUCTIONS: Record<string, string> = {
  not_on_branch:
    "superseded Lervo Knowledge commits remain while HEAD is detached or a Git operation is in progress; the next replica cycle on the branch drops them.",
  under_other_work:
    "superseded Lervo Knowledge commits sit below other commits on this branch, so Lervo does not rewrite them and replication waits; a backup ref under refs/lervo/knowledge-superseded keeps them, and the replica cycle drops them once they are the branch tip.",
  worktree_conflict:
    "superseded Lervo Knowledge commits remain while uncommitted edits touch the same paths; the next replica cycle after those edits are committed drops them.",
};

/** Hub failures only a credential the owner holds can repair (ADR-0561 notice-only exception). */
const CREDENTIAL_FAILURES = new Set(["hub_unauthorized", "token_file_unreadable", "hub_forbidden"]);

/**
 * At most one ownership item, the ADR-0704 local base items, one held-supersession item, and the
 * bounded ADR-0469 continuity items. ADR-0708 retired knowledge publication and its items.
 */
export function knowledgeConvergenceAttentionItems(
  input: KnowledgeConvergenceAttentionInput,
): OperatingAttentionItemV1[] {
  const items: OperatingAttentionItemV1[] = [];
  const verdict = input.owner?.verdict;
  if (verdict !== undefined && (verdict.role === "unverifiable" || verdict.role === "contended")) {
    // ADR-0561: the resident retries ownership coordination every cycle, and a contended
    // standalone host yields until the other host's lease window passes. Only a credential Lervo
    // cannot create is the owner's, and it is a notice.
    const credentials =
      verdict.role === "unverifiable" && CREDENTIAL_FAILURES.has(verdict.failureCode ?? "");
    const remediation = convergenceOwnerRemediation(verdict, input.hubScope ?? null)!;
    const item: KnowledgeConvergenceOwnerAttentionItemV1 = {
      schemaVersion: 1,
      kind: "knowledge_convergence_owner",
      itemId: `knowledge_convergence_owner_${verdict.role}`,
      state: credentials ? "credentials_missing" : "lervo_debt",
      role: verdict.role,
      reason: verdict.reason,
      failureCode: verdict.failureCode ?? null,
      httpStatus: verdict.httpStatus ?? null,
      holderLabel: verdict.holder?.label ?? null,
      observedAt: verdict.observedAt,
      actionOwner: credentials ? "user" : "host resident",
      requiresUserAction: credentials,
      blocking: false,
      instruction: credentials
        ? `Notice: ${remediation} Lervo continues every stage that does not need this credential.`
        : `Lervo debt: ${verdict.failureCode ?? verdict.reason}. The resident stays read-only for knowledge commits and retries ownership coordination on every cycle; nothing waits for the owner. Inspect with lervo knowledge convergence owner status.`,
      recordedInstruction: remediation,
    };
    items.push(item);
  }
  items.push(...localBaseAttentionItems(input.localBase ?? {}));
  const held = input.supersession?.held ?? null;
  if (held !== null) {
    const item: KnowledgePublicationAttentionItemV1 = {
      schemaVersion: 1,
      kind: "knowledge_publication",
      itemId: "knowledge_publication_knowledge_supersession_held",
      // ADR-0561: the replica cycle drops the commits once the branch allows it; Lervo debt.
      state: "lervo_debt",
      failureCode: "knowledge_supersession_held",
      detail: `${held.commitCount} superseded commit(s) held: ${held.reason}`,
      pullRequestUrl: null,
      occurrences: 1,
      firstObservedAt: held.observedAt,
      actionOwner: "host resident",
      requiresUserAction: false,
      blocking: false,
      instruction: `Lervo debt: ${SUPERSESSION_HELD_INSTRUCTIONS[held.reason]!}`,
    };
    items.push(item);
  }
  items.push(
    ...continuityAttentionItems(
      input.continuity?.findings ?? [],
      input.continuity?.state?.observedAt ?? null,
    ),
    ...(input.stageHolds ?? []),
  );
  return items;
}
