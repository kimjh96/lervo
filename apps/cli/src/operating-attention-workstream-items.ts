// The workstream's pending decisions, approvals, and blockers as operating attention items.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";
import {
  sha256,
  STALE_WORKSTREAM_INSTRUCTION,
  workstreamApprovalConsequence,
} from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";

const STALE_INSTRUCTION = `${STALE_WORKSTREAM_INSTRUCTION} Inspect it with lervo workstream current.`;

/**
 * Current workstream items carry the snapshot's authority framing. Stale items are owned by the
 * agent for re-verification: never blocking, never requiring user action, never a directive.
 */
export function workstreamAttentionItems(
  workstream: WorkstreamSnapshot,
  stale: boolean,
): OperatingAttentionItemV1[] {
  return [
    ...(workstream.pendingDecisions ?? []).map((decision): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_decision",
      itemId: decision.decisionId,
      state: stale ? "stale" : "pending",
      consequence: "unclassified",
      decisionId: decision.decisionId,
      question: decision.question,
      choices: decision.choices.map((choice) => ({ ...choice })),
      recommendedChoiceId: decision.recommendedChoiceId,
      // ADR-0561: the principal proxy settles a recorded decision; it never waits for the owner.
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: !stale && decision.blocking,
      instruction: stale
        ? STALE_INSTRUCTION
        : `Settle workstream decision ${decision.decisionId} within the operating mandate through a workstream update.`,
    })),
    ...(workstream.pendingApprovals ?? []).map((approval): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_approval",
      itemId: approval.approvalId,
      state: stale ? "stale" : "lervo_debt",
      consequence: workstreamApprovalConsequence(approval.kind),
      approvalId: approval.approvalId,
      approvalKind: approval.kind,
      summary: approval.summary,
      bindingHash: approval.bindingHash,
      // ADR-0561: a recorded approval is Lervo debt the working agent settles itself.
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: stale
        ? STALE_INSTRUCTION
        : `Lervo debt: cross-check ${approval.approvalId}, make it reversible, apply it against its exact binding hash, report it, and remove it from the workstream.`,
    })),
    ...workstream.blockers.map((summary, blockerIndex): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_blocker",
      itemId: `workstream_blocker_${sha256(summary).slice("sha256:".length, "sha256:".length + 24)}`,
      state: stale ? "stale" : "blocked",
      blockerIndex,
      summary,
      actionOwner: stale ? "agent" : "unassigned",
      requiresUserAction: false,
      blocking: !stale,
      instruction: stale
        ? STALE_INSTRUCTION
        : "Inspect the blocker against current repository evidence before assigning an action owner.",
    })),
  ];
}
