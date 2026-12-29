import {
  catalogRuleTexts,
  canonicalJson,
  createDurableInstructionPlan,
  generatedRuleReader,
  instructionCaptureRoute,
  RULE_TEXT_INVALID,
  sha256,
  type DurableInstructionCatalogInspection,
  type DurableInstructionPlan,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import {
  readStoreInstructionPlanning,
  storePlanReaders,
  type PlannedWords,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
import {
  planWordsSaidNow,
  RESTATES_INACTIVE_RULE,
  SENTENCES_OVER_SINCE,
  wakeRuleAsItStands,
} from "./rule-sentences-over.js";
import { restatedWordsOf, ruleOutOfForce } from "./durable-instruction-restatement-stop.js";
import { crossCheckCapturedInstruction } from "./instruction-capture-cross-check.js";
import { holdOwnerRule, type ProposedOwnerRule } from "./instruction-capture-held-rule.js";
import { heldExceptionText } from "./instruction-capture-held-rule-text.js";
import {
  contradictedLaterRules,
  laterRulesById,
  type NamedLaterRule,
} from "./instruction-capture-later-rule.js";
import {
  LATER_WORDS_CONFLICT,
  newestSaidAt,
  rulePathsSaidAfter,
  rulesSaidLater,
} from "./instruction-capture-rule-source.js";
import { keepRuleStatedAgain, settleCoveredRule } from "./instruction-capture-covered-rule.js";
import { storeAgreedInstruction } from "./instruction-capture-agreed-rule.js";
import { ruleSourceCheck } from "./instruction-capture-rule-check.js";
import { saysRuleAnew } from "./instruction-capture-rule-restated.js";
import { sourceTurns } from "./instruction-capture-source-turns.js";
import { recordConversationCandidate } from "./instruction-capture-stored-candidate.js";
import {
  recordInstructionCaptureDisagreement,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import type {
  CoveredRuleUnknown,
  HeldCapture,
  InstructionCaptureState,
} from "./instruction-capture-state.js";
import { routeOwnerFeedbackToAgent } from "./instruction-capture-agent-feedback.js";
import { routeOwnerInstructionToAgent } from "./instruction-capture-agent-instruction.js";
import {
  readCaptureCitations,
  restatementOf,
  restatementTurns,
  type RestatementHoldReason,
} from "./instruction-capture-restatement.js";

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
  /** ADR-0938: covered, but the rule it states again took no new time, and why. */
  | CoveredRuleUnknown
  | "rejected"
  | "regenerate"
  | "retry"
  /** ADR-0693: a correction about the addressed agent alone became that agent's memory. */
  | "agent_feedback"
  | "agent_instruction"
  /** The rule it would replace came from later owner words, so it is held, not stored. */
  | "later_words"
  /** Its text still does not fit a rule on the last attempt, so the stage holds it as it is here. */
  | { unfit: ProposedOwnerRule }
  /** ADR-0809: a restatement or a cited rule that settled without being stored, and why. */
  | RestatementHoldReason
  /** ADR-0979: covered by this rule, already stored from the same words. */
  | { statedBy: string }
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

/** Holds one item; the same capture settled again, after a cycle that ended early, is one item. */
function holdInState(state: InstructionCaptureState, entry: HeldCapture): void {
  state.held = [...state.held.filter((item) => item.captureId !== entry.captureId), entry];
}

/** A rule whose text does not fit one, as it is held: with its exceptions. */
function unfitRule({
  title,
  statement,
  exceptions,
}: InstructionCaptureAssessment["durableInstruction"]): ProposedOwnerRule {
  return {
    title: title ?? "",
    statement: [statement ?? "", ...exceptions.map(heldExceptionText)].join("\n"),
  };
}

/** The instruction planned as words said now, or as the words the rule it restates came from. */
async function planInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  now: Date;
  store: StoreInstructionPlanning | null;
  restates: { path: string } | null;
  instruction: InstructionCaptureAssessment["durableInstruction"];
}): Promise<DurableInstructionPlan> {
  const { capture, instruction, restates, store } = input;
  const root = input.context.storage.paths.repositoryRoot;
  const plan = (words: PlannedWords) =>
    createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: input.context.storage.manifest.projectId,
      requestDigest: capture.promptDigest,
      resolverResultDigest: sha256(canonicalJson(input.assessment)),
      instruction,
      ...storePlanReaders(store, words),
      ...(restates === null ? {} : { restates: restates.path }),
    });
  if (restates !== null) return plan("said_before");
  return planWordsSaidNow({
    repositoryRoot: root,
    store,
    saidAt: async () => newestSaidAt(await sourceTurns(root, capture, input.now)),
    plan,
  });
}

async function materializeInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  state: InstructionCaptureState;
  now: Date;
  /** The attempts of an ordinary turn end here, so what is not settled now is dropped. */
  lastAttempt: boolean;
}): Promise<CaptureOutcome | "unfit_text"> {
  const { assessment, capture, catalog } = input;
  const root = input.context.storage.paths.repositoryRoot;
  // ADR-0687: once the store holds the owner rules, the statement is planned against them.
  const store = await readStoreInstructionPlanning(root);
  const readRule = store?.readRule ?? generatedRuleReader(root);
  // ADR-0809: the sections the words point to, read as they are now, and the rule they restate.
  const cited = await readCaptureCitations(root, capture, readRule);
  if (cited.status === "out_of_force") return "covered";
  if (cited.status === "unreadable") return "cited_section_unreadable";
  const sections = cited.status === "ready" ? cited.sections : [];
  const restates = cited.status === "ready" ? cited.restates : null;
  const instruction =
    restates === null
      ? assessment.durableInstruction
      : restatementOf(assessment.durableInstruction, restates);
  const plan = await planInstruction({ ...input, store, restates, instruction });
  // The rule ended after the words. One an agent submitted is held, so its author sees why; the
  // settled turn of any other says that the rule its words state is not in force.
  if (plan.reasonIds.includes(RESTATES_INACTIVE_RULE))
    return capture.retained === true ? RESTATES_INACTIVE_RULE : "covered_rule_not_in_force";
  const overSince = plan.reasonIds.includes(SENTENCES_OVER_SINCE);
  // Restating a rule out of force, or one with sentences that are over, brings all of it back, so
  // it is never covered. Words said before those sentences were over bring none of them back.
  const partsOver =
    restates === null &&
    !overSince &&
    plan.targetPath !== null &&
    (store?.partsOver(plan.targetPath) ?? null);
  const restated =
    Boolean(partsOver) ||
    (plan.ruleId !== null && store?.inactiveRuleIds.has(plan.ruleId) === true);
  // A rule's ID is its title, statement, scope, and exceptions: the same ID is the same rule.
  if (restates !== null && (plan.status === "current" || plan.ruleId === restates.ruleId))
    return "restatement_unchanged";
  // ADR-0938: the rule in force these words state again, when its plan names it.
  const current = restates === null && !restated && plan.status === "current" ? plan.ruleId : null;
  if (restates === null && !restated && current === null && instruction.conflict === "covered")
    return settleCoveredRule({ ...input, store, readRule });
  if (plan.status === "ungrounded")
    return input.lastAttempt && plan.reasonIds.includes(RULE_TEXT_INVALID) ? "unfit_text" : "retry";
  if (plan.status !== "ready" && current === null) return "ignored";
  // A restatement that would leave the old rule in force beside it is no restatement.
  if (restates !== null && !plan.replacedPaths.includes(restates.path))
    return "restated_rule_not_replaced";
  // The words are not new, so they bring back no rule that was ended (ADR-0938).
  if (
    restates !== null &&
    plan.targetPath !== null &&
    (await ruleOutOfForce(root, store, plan.targetPath))
  )
    return RESTATES_INACTIVE_RULE;
  // Later words win by when the owner said them: a turn that waited never replaces a newer rule.
  // A restatement rests on the very messages of the rule it restates, said when they were.
  const turns =
    restates?.source == null
      ? await sourceTurns(root, capture, input.now)
      : restatementTurns(restates.source, capture);
  // Words the rule's source already holds, or none said later, add nothing, so nothing is asked.
  const inForce = partsOver ? plan.ruleId : current;
  if (inForce !== null && !(await saysRuleAnew(root, inForce, turns))) return "covered";
  const saidAt = newestSaidAt(turns);
  const keepLater = async (laterRules: readonly NamedLaterRule[]): Promise<CaptureOutcome> => {
    const { title, statement } = instruction;
    const kept = await holdOwnerRule(root, {
      proposed: { title: title ?? "", statement: statement ?? "" },
      reasonIds: ["later_owner_words_kept"],
      laterRules,
      now: input.now,
      ...(restates === null ? {} : { restates: restates.ruleId }),
    });
    return kept === null ? "retry" : "later_words";
  };
  const replaces = [...plan.replacedPaths, ...plan.heldReplacementPaths];
  const later = await rulesSaidLater(root, replaces, saidAt);
  if (later.length > 0) return keepLater(await laterRulesById(root, later, "would_be_replaced"));
  const check = await crossCheckCapturedInstruction({
    context: input.context,
    capture,
    instruction,
    replacedPaths: plan.replacedPaths,
    // A rule it leaves in force beside it must not be contradicted either.
    laterPaths: await rulePathsSaidAfter(root, saidAt),
    catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
    ruleTexts: catalogRuleTexts(catalog),
    readRule,
    sourceRevision: catalog.sourceSnapshotId,
    ...(sections.length === 0 ? {} : { citedSections: sections }),
    ...(restates === null ? {} : { restates: { path: restates.path, text: restates.text } }),
  });
  if (check.status === "deferred") return { deferred: check.reason };
  if (check.status === "failed") return "retry";
  if (check.status === "agree" || check.status === "disagree")
    input.state.budget.tokensToday += check.tokens;
  // The owner's later words win; asking again would not change them.
  if (check.status === "disagree" && check.reasonIds.includes(LATER_WORDS_CONFLICT))
    return keepLater(await contradictedLaterRules(root, check.laterConflicts));
  if (check.status === "disagree" && input.capture.crossCheckDisagreement === undefined) {
    await recordInstructionCaptureDisagreement(root, capture, check.reasonIds);
    return "regenerate";
  }
  if (check.status === "disagree") {
    holdInState(
      input.state,
      held({
        capture,
        kind: "cross_check_disagreement",
        title: instruction.title!,
        statement: instruction.statement!,
        subjectKey: null,
        now: input.now,
      }),
    );
    return "rejected";
  }
  const agreed = { ...check, verdict: check.status };
  // Older than what took some of a dormant rule's sentences, the words wake it without them.
  const stated = current ?? (overSince ? plan.ruleId : null);
  if (stated !== null) {
    const { statement, exceptions } = instruction;
    const rule = { ruleId: stated, statement: statement ?? "", exceptions, turns };
    if (overSince) await wakeRuleAsItStands(root, stated, input.now);
    await keepRuleStatedAgain(root, { ...rule, check: agreed, now: input.now });
    return overSince ? "covered_rule_parts_over" : "covered";
  }
  return storeAgreedInstruction({
    ...input,
    plan,
    instruction,
    check: ruleSourceCheck("registered", agreed, input.now),
    turns,
    sections,
    quotes: restates?.source?.ownerWords ?? [],
    ...(restates === null
      ? {}
      : { restates: restates.path, restatedWords: restatedWordsOf(saidAt, check.laterRules) }),
  });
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
  /** The attempts of an ordinary turn end here, so what is not settled now is dropped. */
  lastAttempt: boolean;
}): Promise<CaptureOutcome> {
  const route = instructionCaptureRoute(input.assessment);
  if (route === "ignored") return "ignored";
  if (route === "personal_preference") return "personal_preference";
  if (route === "instruction") {
    const routed =
      (await routeOwnerFeedbackToAgent(input)) ?? (await routeOwnerInstructionToAgent(input));
    if (routed !== null) return "outcome" in routed ? routed.outcome : routed;
    const outcome = await materializeInstruction(input);
    if (outcome !== "unfit_text") return outcome;
    return { unfit: unfitRule(input.assessment.durableInstruction) };
  }
  const decision = input.assessment.decision!;
  const documented = await materializeInstruction({
    ...input,
    assessment: decisionAsInstruction(input.assessment),
  });
  // Only a decision whose text cannot be a rule is held for later documentation.
  if (documented !== "unfit_text") return documented;
  const entry = held({
    capture: input.capture,
    kind: "decision",
    title: decision.title,
    statement: decision.statement,
    subjectKey: decision.subjectKey,
    now: input.now,
  });
  holdInState(input.state, entry);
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
