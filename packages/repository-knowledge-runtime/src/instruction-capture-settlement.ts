import {
  catalogRuleTexts,
  canonicalJson,
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  generatedRuleReader,
  instructionCaptureRoute,
  sha256,
  storeDurableInstructionCandidate,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { readStoreInstructionPlanning, storePlanReaders } from "./instruction-store-planning.js";
import { crossCheckCapturedInstruction } from "./instruction-capture-cross-check.js";
import { checkCapturedHeldReplacements } from "./instruction-capture-held-check.js";
import { appendInstructionCaptureEvent } from "./instruction-capture-events.js";
import { findOwnerTurnByMessageId } from "./instruction-capture-owner-turn.js";
import { holdOwnerRule } from "./instruction-capture-held-rule.js";
import {
  LATER_WORDS_CONFLICT,
  newestSaidAt,
  recordRuleSource,
  rulePathsSaidAfter,
  rulesSaidLater,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";
import {
  recordInstructionCaptureDisagreement,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { exchangeOf } from "./instruction-capture-exchange.js";
import type { HeldCapture, InstructionCaptureState } from "./instruction-capture-state.js";
import { routeOwnerFeedbackToAgent } from "./instruction-capture-agent-feedback.js";
import { routeOwnerInstructionToAgent } from "./instruction-capture-agent-instruction.js";

/**
 * `rejected`: the independent cross-check disagreed again after one regeneration, so the rule was
 * not stored and is recorded as Lervo's own debt. `regenerate`: the first disagreement; the turn
 * stays queued and is assessed again with the reasons as evidence. `retry`: the rule text or the
 * cross-check verdict was unusable and the turn is attempted again. `deferred`: the cross-check
 * could not run now; the turn stays queued.
 */
type CaptureOutcome =
  | "instruction_candidate"
  | "held"
  | "ignored"
  | "personal_preference"
  | "covered"
  | "rejected"
  | "regenerate"
  | "retry"
  /** ADR-0693: a correction about the addressed agent alone became that agent's memory. */
  | "agent_feedback"
  | "agent_instruction"
  /** The rule it would replace came from later owner words, so it is held, not stored. */
  | "later_words"
  | { deferred: string };

function held(input: {
  capture: QueuedInstructionCapture;
  kind: HeldCapture["kind"];
  title: string;
  statement: string;
  subjectKey: string | null;
  now: Date;
}): HeldCapture {
  return {
    captureId: input.capture.captureId,
    kind: input.kind,
    source: input.capture.source,
    title: input.title,
    statement: input.statement,
    subjectKey: input.subjectKey,
    summaryHash: sha256(
      canonicalJson({
        title: input.title,
        statement: input.statement,
        subjectKey: input.subjectKey,
      }),
    ),
    capturedAt: input.now.toISOString(),
  };
}

/** Records the ADR-0457 conversation event for a candidate that came from a managed conversation. */
function recordConversationCandidate(input: {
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

async function materializeInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  state: InstructionCaptureState;
  now: Date;
}): Promise<CaptureOutcome> {
  const { assessment, capture, catalog } = input;
  const root = input.context.storage.paths.repositoryRoot;
  // ADR-0687: once the store holds the owner rules, the statement is planned against them.
  const store = await readStoreInstructionPlanning(root);
  const plan = await createDurableInstructionPlan({
    repositoryRoot: root,
    projectId: input.context.storage.manifest.projectId,
    requestDigest: capture.promptDigest,
    resolverResultDigest: sha256(canonicalJson(assessment)),
    instruction: assessment.durableInstruction,
    ...storePlanReaders(store),
  });
  // Restating a dormant, superseded, or retired rule reactivates it, so it is never covered.
  const restated = plan.ruleId !== null && store?.inactiveRuleIds.has(plan.ruleId) === true;
  if (
    !restated &&
    (plan.status === "current" || assessment.durableInstruction.conflict === "covered")
  )
    return "covered";
  if (plan.status === "ungrounded") return "retry";
  if (plan.status !== "ready") return "ignored";
  // Later words win by when the owner said them: a turn that waited never replaces a newer rule.
  const turns = await sourceTurns(root, capture, input.now);
  const saidAt = newestSaidAt(turns);
  const keepLater = async (): Promise<CaptureOutcome> => {
    const { title, statement } = assessment.durableInstruction;
    const kept = await holdOwnerRule(root, {
      proposed: { title: title ?? "", statement: statement ?? "" },
      reasonIds: ["later_owner_words_kept"],
      now: input.now,
    });
    return kept === null ? "retry" : "later_words";
  };
  const replaces = [...plan.replacedPaths, ...plan.heldReplacementPaths];
  if ((await rulesSaidLater(root, replaces, saidAt)).length > 0) return keepLater();
  const check = await crossCheckCapturedInstruction({
    context: input.context,
    capture,
    instruction: assessment.durableInstruction,
    replacedPaths: plan.replacedPaths,
    // A rule it leaves in force beside it must not be contradicted either.
    laterPaths: await rulePathsSaidAfter(root, saidAt),
    catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
    ruleTexts: catalogRuleTexts(catalog),
    readRule: store?.readRule ?? generatedRuleReader(root),
    sourceRevision: catalog.sourceSnapshotId,
  });
  if (check.status === "deferred") return { deferred: check.reason };
  if (check.status === "failed") return "retry";
  if (check.status === "agree" || check.status === "disagree")
    input.state.budget.tokensToday += check.tokens;
  // The owner's later words win; asking again would not change them.
  if (check.status === "disagree" && check.reasonIds.includes(LATER_WORDS_CONFLICT))
    return keepLater();
  if (check.status === "disagree" && input.capture.crossCheckDisagreement === undefined) {
    await recordInstructionCaptureDisagreement(
      input.context.storage.paths.repositoryRoot,
      input.capture,
      check.reasonIds,
    );
    return "regenerate";
  }
  if (check.status === "disagree") {
    const { title, statement } = assessment.durableInstruction;
    input.state.held.push(
      held({
        capture,
        kind: "cross_check_disagreement",
        title: title!,
        statement: statement!,
        subjectKey: null,
        now: input.now,
      }),
    );
    return "rejected";
  }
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
      instruction: assessment.durableInstruction,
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
    statement: assessment.durableInstruction.statement ?? "",
    exceptions: assessment.durableInstruction.exceptions,
    turns,
    quotes: [],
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

/**
 * The owner's messages a rule came from, each with when the owner said it. A cycle assesses only
 * the owner's words: a numbered message, with when the owner sent it, or a submitted rule's
 * messages, which name their numbers and are found again among the owner's kept turns, since a
 * submitted rule may be queued days after them. A message no longer kept has no known time, and
 * never counts as the latest. A submitted rule without numbers was confirmed at a terminal.
 */
async function sourceTurns(
  root: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<RuleSourceTurn[]> {
  // ADR-0702: an exchange's rule rests on each of its messages, each said at its own time.
  const exchange = exchangeOf(capture);
  if (exchange !== undefined)
    return [...exchange.earlier, capture].map((message) => ({
      turn: message.ownerTurn,
      precedingAgentTurn: message.precedingAgentTurn,
      via: "app" as const,
      messageId: message.messageId ?? null,
      saidAt: message.saidAt ?? message.enqueuedAt,
    }));
  const ids = capture.messageIds ?? (capture.messageId === undefined ? [] : [capture.messageId]);
  const whole = { turn: capture.ownerTurn, precedingAgentTurn: capture.precedingAgentTurn };
  if (ids.length === 0)
    return [{ ...whole, via: "terminal", messageId: null, saidAt: capture.enqueuedAt }];
  if (capture.retained !== true)
    return [
      { ...whole, via: "app", messageId: ids[0]!, saidAt: capture.saidAt ?? capture.enqueuedAt },
    ];
  const kept = await Promise.all(ids.map((id) => findOwnerTurnByMessageId(root, id, now)));
  // One message is the queued text itself, so its number is right whether or not it is kept.
  if (ids.length === 1)
    return [{ ...whole, via: "app", messageId: ids[0]!, saidAt: kept[0]?.recordedAt ?? null }];
  if (kept.every((turn) => turn !== null))
    return kept.map((turn) => ({
      turn: turn!.turn,
      precedingAgentTurn: turn!.precedingAgentTurn,
      via: "app",
      messageId: turn!.messageId!,
      saidAt: turn!.recordedAt,
    }));
  // Messages past their seven days: from the app, and a wrong number is worse than none.
  return [{ ...whole, via: "app", messageId: null, saidAt: null }];
}

/**
 * ADR-0561: an owner decision enters canon through the same reviewed path as an owner rule. It is
 * normalized as a repository-wide canonical rule whose title and statement are the decision's, so
 * the independent cross-check judges it against the owner turn before it is stored and applied.
 */
function decisionAsInstruction(
  assessment: InstructionCaptureAssessment,
): InstructionCaptureAssessment {
  const decision = assessment.decision!;
  return {
    ...assessment,
    durableInstruction: {
      ...assessment.durableInstruction,
      disposition: "canonical",
      speechAct: "directive",
      authority: "explicit_user",
      durability: "repository",
      operation: "add",
      scope: { kind: "repository", paths: [] },
      title: decision.title,
      statement: decision.statement,
      exceptions: [],
      conflict: assessment.durableInstruction.conflict === "covered" ? "covered" : "none",
      replaces: [],
    },
  };
}

export async function settleInstructionCapture(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  state: InstructionCaptureState;
  now: Date;
}): Promise<CaptureOutcome> {
  const route = instructionCaptureRoute(input.assessment);
  if (route === "ignored") return "ignored";
  if (route === "personal_preference") return "personal_preference";
  if (route === "instruction") {
    const routed =
      (await routeOwnerFeedbackToAgent(input)) ?? (await routeOwnerInstructionToAgent(input));
    if (routed !== null) return "outcome" in routed ? routed.outcome : routed;
    return materializeInstruction(input);
  }
  const decision = input.assessment.decision!;
  const documented = await materializeInstruction({
    ...input,
    assessment: decisionAsInstruction(input.assessment),
  });
  // Only a decision that cannot be grounded as a rule at all is held for later documentation.
  if (documented !== "ignored") return documented;
  const entry = held({
    capture: input.capture,
    kind: "decision",
    title: decision.title,
    statement: decision.statement,
    subjectKey: decision.subjectKey,
    now: input.now,
  });
  input.state.held.push(entry);
  recordConversationCandidate({
    context: input.context,
    capture: input.capture,
    kind: "decision",
    subjectKey: decision.subjectKey,
    summaryHash: entry.summaryHash,
    candidateId: input.capture.captureId,
    occurredAt: input.now.toISOString(),
  });
  return "held";
}
