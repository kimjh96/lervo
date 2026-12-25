import type { OwnerReasoningContext } from "./supervision-reasoning-context.js";
import {
  ownerEvidenceReferences,
  ownerHandoffReferences,
} from "./supervision-reasoning-references.js";

/**
 * The model-facing view of an owner reasoning context. The stored artifact and its canonical
 * verification keep every fact; this view drops the duplicated planning workstream, notes an older
 * snapshot still carries (retired by ADR-0866), and the detail of cancelled assignments, which a
 * live decision cannot act on. ADR-0608: it also
 * labels each pending incoming handoff and each result with the short reference a decision cites.
 */
export function ownerReasoningPromptContext(context: OwnerReasoningContext): unknown {
  const { facts } = context;
  const cancelled = new Set(
    facts.assignments
      .filter((assignment) => assignment.status === "cancelled")
      .map((assignment) => assignment.assignmentId),
  );
  const { notes: _retiredNotes, droppedNoteCount: _retiredCount, ...workstream } = facts.workstream;
  const handoffs = ownerHandoffReferences(facts);
  const evidence = ownerEvidenceReferences(facts);
  return {
    ...context,
    results: context.results.map((result) => ({
      evidenceReference: evidence.referenceOf(result.contentHash) ?? null,
      ...result,
    })),
    facts: {
      ...facts,
      peers: facts.peers.map((peer) => ({
        ...peer,
        incoming: peer.incoming.map((item) => ({
          handoffReference: handoffs.referenceOf(item.handoffHash) ?? null,
          ...item,
        })),
      })),
      handoffs: { ...facts.handoffs, pendingIncoming: [...handoffs.references] },
      workstream,
      assignments: facts.assignments.map((assignment) =>
        cancelled.has(assignment.assignmentId)
          ? {
              assignmentId: assignment.assignmentId,
              status: assignment.status,
              failureCode: assignment.failureCode,
            }
          : assignment,
      ),
      responsibilities: facts.responsibilities.map((item) =>
        cancelled.has(item.assignmentId)
          ? { assignmentId: item.assignmentId, binding: "omitted_cancelled" }
          : item,
      ),
    },
    planning: { ...context.planning, workstream: "identical_to_facts.workstream" },
  };
}
