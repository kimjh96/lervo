import {
  createDurableInstructionCandidate,
  durableInstructionCatalogDigest,
  sha256,
  storeDurableInstructionCandidate,
  type CitedSectionText,
  type DurableInstructionCatalogInspection,
  type DurableInstructionPlan,
  type DurableInstructionRestatedWords,
  type GroundedDurableInstruction,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { appendInstructionCaptureEvent } from "./instruction-capture-events.js";
import type { CapturedHeldCheck } from "./instruction-capture-held-check.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import type { RuleSourceCheck } from "./instruction-capture-rule-check.js";
import { recordRuleSource, type RuleSourceTurn } from "./instruction-capture-rule-source.js";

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
 * Stores a rule the cross-checks agreed with as a candidate and records where it came from: the
 * owner turns, the words it quotes, and the sections as they were checked (ADR-0809).
 */
export async function storeCheckedInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  now: Date;
  plan: DurableInstructionPlan;
  instruction: GroundedDurableInstruction;
  /** ADR-0782: the decision on each rule the plan holds, or null when there was none to make. */
  checked: Extract<CapturedHeldCheck, { status: "checked" }> | null;
  /** ADR-0959: how the check judged the text it agreed with. */
  check: RuleSourceCheck;
  turns: RuleSourceTurn[];
  sections: CitedSectionText[];
  quotes: string[];
  /** The path of the rule this one restates (ADR-0809); the apply replaces it whatever its title. */
  restates?: string;
  /** With `restates`: when its words were said, and the later rules the check compared (ADR-0938). */
  restatedWords?: DurableInstructionRestatedWords;
}): Promise<"instruction_candidate"> {
  const { assessment, capture, catalog, plan, instruction, checked, turns, sections } = input;
  const root = input.context.storage.paths.repositoryRoot;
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
      checkedReplacedParts: checked?.replacedParts ?? [],
      // Why each other held rule stays; the apply records it in the rule's version (ADR-0782).
      checkedKept: checked?.kept ?? [],
      ...(input.restates === undefined ? {} : { restates: input.restates }),
      ...(input.restatedWords === undefined ? {} : { restatedWords: input.restatedWords }),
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
    check: input.check,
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
