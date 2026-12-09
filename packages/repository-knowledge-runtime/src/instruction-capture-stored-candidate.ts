import {
  createDurableInstructionCandidate,
  durableInstructionCatalogDigest,
  sha256,
  storeDurableInstructionCandidate,
  type CitedSectionText,
  type DurableInstructionCatalogInspection,
  type DurableInstructionPlan,
  type GroundedDurableInstruction,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { appendInstructionCaptureEvent } from "./instruction-capture-events.js";
import { checkCapturedHeldReplacements } from "./instruction-capture-held-check.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { recordRuleSource, type RuleSourceTurn } from "./instruction-capture-rule-source.js";
import type { InstructionCaptureState } from "./instruction-capture-state.js";
import type { StoreInstructionPlanning } from "./instruction-store-planning.js";

/** Records the ADR-0457 conversation event for a candidate that came from a managed conversation. */
export function recordConversationCandidate(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  kind: "decision" | "instruction";
  subjectKey: string;
  summaryHash: string;
  candidateId: string;
  occurredAt: string;
}): void {
  if (input.capture.source !== "conversation" || input.capture.conversation === null) return;
  appendInstructionCaptureEvent({
    storage: input.context.storage,
    type: "conversation.knowledge_candidate.recorded",
    correlationId: `${input.capture.captureId}\0${input.candidateId}`,
    occurredAt: input.occurredAt,
    payload: {
      conversationEventId: input.capture.conversation.conversationEventId,
      agentId: input.capture.conversation.agentId,
      kind: input.kind,
      subjectKeyDigest: sha256(input.subjectKey),
      summaryHash: input.summaryHash,
      candidateId: input.candidateId,
      occurredAt: input.occurredAt,
    },
  });
}

/**
 * Stores a rule the cross-check agreed with as a candidate and records where it came from: the
 * owner turns, the words it quotes, and the sections as they were checked (ADR-0809).
 */
export async function storeCheckedInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  state: InstructionCaptureState;
  now: Date;
  plan: DurableInstructionPlan;
  instruction: GroundedDurableInstruction;
  store: StoreInstructionPlanning | null;
  turns: RuleSourceTurn[];
  sections: CitedSectionText[];
  quotes: string[];
}): Promise<"instruction_candidate" | { deferred: string }> {
  const { assessment, capture, catalog, plan, instruction, store, turns, sections } = input;
  const root = input.context.storage.paths.repositoryRoot;
  // ADR-0782: one rule the statement reverses or repeats is superseded in its own version.
  const checked = await checkCapturedHeldReplacements({
    context: input.context,
    captureId: capture.captureId,
    plan,
    readRule: store?.readRule ?? null,
    sourceRevision: catalog.sourceSnapshotId,
  });
  if (checked?.status === "deferred") return { deferred: checked.reason };
  if (checked !== null) input.state.budget.tokensToday += checked.tokens;
  const candidate = await storeDurableInstructionCandidate({
    repositoryRoot: root,
    candidate: createDurableInstructionCandidate({
      plan,
      provider: input.context.provider,
      sourceSnapshotId: catalog.sourceSnapshotId,
      instruction,
      now: input.now,
      instructionCatalogDigest: durableInstructionCatalogDigest(
        catalog.semanticCatalog.canonicalInstructions.entries,
      ),
      capture: { source: capture.source, captureId: capture.captureId },
      checkedSupersedes: checked?.supersedes ?? [],
      // Why each other held rule stays; the apply records it in the rule's version (ADR-0782).
      checkedKept: checked?.kept ?? [],
    }),
  });
  await recordRuleSource(root, {
    ruleId: candidate.ruleId,
    statement: instruction.statement ?? "",
    exceptions: instruction.exceptions,
    turns,
    // A restatement keeps the very words its rule rests on, so it is judged on them again.
    quotes: input.quotes,
    // The sections as the cross-check agreed with them, so a later change is judged again.
    citedSections: sections,
    now: input.now,
  });
  const occurredAt = input.now.toISOString();
  appendInstructionCaptureEvent({
    storage: input.context.storage,
    type: "knowledge.instruction_candidate.captured",
    correlationId: `${capture.captureId}\0${candidate.candidateId}`,
    occurredAt,
    payload: {
      candidateId: candidate.candidateId,
      captureId: capture.captureId,
      source: capture.source,
      // `instructionCaptureRoute` sends only rule, correction, and rule-shaped decision classes here.
      captureClass: assessment.captureClass,
      turnDigest: capture.promptDigest,
      occurredAt,
    },
  });
  recordConversationCandidate({
    context: input.context,
    capture,
    kind: "instruction",
    subjectKey: candidate.ruleId,
    summaryHash: candidate.proposedContentHash,
    candidateId: candidate.candidateId,
    occurredAt,
  });
  return "instruction_candidate";
}
