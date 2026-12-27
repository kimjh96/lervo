import type {
  CapturedDecisionAttentionItemV1,
  CitedSectionDivergedAttentionItemV1,
  DurableInstructionCandidateAttentionItemV1,
  InstructionCaptureBlockedAttentionItemV1,
  OperatingAttentionItemV1,
  OwnerWordsDroppedAttentionItemV1,
  TerminalTextsUnreadAttentionItemV1,
  OwnerTurnsTooLongAttentionItemV1,
  OwnerTurnsUnreadAttentionItemV1,
} from "@lervo/application-contract";
import {
  RULE_TEXT_INVALID,
  type DurableInstructionCandidateInspection,
  type GeneratedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  INSTRUCTION_FOLDER_FULL_CODE,
  instructionHeldSentence,
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  type GeneratedInstructionCapacity,
  type HeldCapture,
  type InstructionApplyFailure,
  type UnreadTerminalTexts,
  type LongOwnerTurns,
  type UnreadOwnerTurns,
  type DivergedCitedRule,
} from "@lervo/repository-knowledge-runtime";

import { boundedAttentionLine } from "./attention-line.js";
import {
  captureSourceAttentionItems,
  captureSourceCompactLines,
  type UnreadCaptureSource,
} from "./capture-source-attention.js";
import { ownerTurnsTooLongItem } from "./long-owner-turns-attention.js";
import { citedSectionDivergedItems, citedSectionDivergedStep } from "./cited-section-attention.js";
import type { DroppedOwnerWords } from "./owner-words-held.js";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";
import {
  OWNER_TURNS_UNREAD_RECOMMENDATION,
  ownerTurnsUnreadItem,
  type UNREAD_COUNT_UNREADABLE,
} from "./unread-owner-turns-attention.js";

/** Rebuildable capture state the attention projection and compact prompt read (ADR-0467). */
export interface InstructionCaptureAttentionInput {
  candidates: readonly DurableInstructionCandidateInspection[];
  held: readonly HeldCapture[];
  applied: {
    rules: readonly GeneratedDurableInstruction[];
    totalCount: number;
    /** The Lervo store holds them; the rule folder is gone (pli_b73d6776). */
    inStore?: boolean;
    /** The store holds them and could not be read, so none is listed; not the same as none. */
    unreadable?: boolean;
  };
  /**
   * Set when this host does not own convergence now, as with a hand-written owner file that
   * still names the retired Hub (ADR-0694): the holder's label, or null. Undefined when it may apply.
   */
  applyElsewhere?: { holderLabel: string | null };
  /** Owner turns this host may not assess because it has no background-work authority. */
  authorityBlocked?: { since: string; queuedCount: number } | null;
  /** Texts in terminals that are read for no rule (ADR-0700). */
  terminalTexts?: UnreadTerminalTexts | null;
  /** The owner's turns too long to keep or to assess, by count and size. */
  longTurns?: LongOwnerTurns | null;
  /** The owner's messages that left the full queue before they were read (ADR-1006). */
  unreadTurns?: UnreadOwnerTurns | typeof UNREAD_COUNT_UNREADABLE | null;
  /** The owner's words given up before the app said their agent got them (ADR-0700). */
  droppedWords?: DroppedOwnerWords | null;
  /** This host's last apply failure per candidate; recorded only where candidates are applied. */
  applyFailures?: ReadonlyMap<string, InstructionApplyFailure>;
  /** The owner-rule folder's limit and count, read only when a candidate was refused as full. */
  capacity?: GeneratedInstructionCapacity;
  /** Rules the check found no longer state what a section they cite says (ADR-0809). */
  citedDiverged?: DivergedCitedRule[];
  /** The sources that are there and did not read: what they hold is unknown, never none. */
  unreadSources?: readonly UnreadCaptureSource[];
}

/** #834: a candidate the full rule folder refused is held, not merely waiting. */
function heldAtLimit(candidateId: string, input: InstructionCaptureAttentionInput): boolean {
  return (
    input.capacity !== undefined &&
    input.applyFailures?.get(candidateId)?.code === INSTRUCTION_FOLDER_FULL_CODE
  );
}

/**
 * ADR-0687: the project's rules are in the knowledge store and this checkout's event writer cannot
 * write it yet, so the rule waits in the capture queue until this checkout upgrades.
 */
function heldForUpgrade(candidateId: string, input: InstructionCaptureAttentionInput): boolean {
  return input.applyFailures?.get(candidateId)?.code === KNOWLEDGE_WRITER_UPGRADE_PENDING;
}

const UPGRADE_HELD_SENTENCE =
  "Held, not in force: this project's owner rules are in the Lervo store, and this checkout's event writer cannot write it yet. It applies after this checkout upgrades (lervo upgrade); nothing is lost.";

function ownerHost(input: InstructionCaptureAttentionInput): string {
  return input.applyElsewhere?.holderLabel === null || input.applyElsewhere === undefined
    ? "the convergence owner host"
    : `the convergence owner host (${input.applyElsewhere.holderLabel})`;
}

function applyFailureNote(failure: InstructionApplyFailure | undefined): string {
  return failure === undefined
    ? ""
    : ` The last apply attempt failed with ${failure.code} at ${failure.lastFailedAt} (${failure.attempts} attempt${failure.attempts === 1 ? "" : "s"} since ${failure.firstFailedAt}).`;
}

function candidateItem(
  candidate: DurableInstructionCandidateInspection,
  input: InstructionCaptureAttentionInput,
): DurableInstructionCandidateAttentionItemV1 {
  const failure = applyFailureNote(input.applyFailures?.get(candidate.candidateId));
  const held = heldAtLimit(candidate.candidateId, input)
    ? `${instructionHeldSentence(input.capacity!, candidate.candidateId)} `
    : heldForUpgrade(candidate.candidateId, input)
      ? `${UPGRADE_HELD_SENTENCE} `
      : "";
  return {
    schemaVersion: 1,
    kind: "durable_instruction_candidate",
    itemId: `durable_instruction_${candidate.candidateId}`,
    state: "pending_apply",
    candidateId: candidate.candidateId,
    candidateHash: candidate.candidateHash,
    captureSource: candidate.captureSource ?? "explicit_intake",
    title: candidate.instruction.title ?? candidate.ruleId,
    targetPath: candidate.targetPath,
    createdAt: candidate.createdAt,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: boundedAttentionLine(
      held !== ""
        ? `${held}Inspect it with lervo knowledge instruction status ${candidate.candidateId}.`
        : input.applyElsewhere === undefined
          ? `The knowledge resident applies this stored owner rule in its next cycle; inspect it with lervo knowledge instruction status ${candidate.candidateId}.${failure}`
          : `This host does not own knowledge convergence now, so the knowledge resident applies this stored owner rule once it does; inspect it with lervo knowledge instruction status ${candidate.candidateId}.${failure}`,
    ),
  };
}

/** When a held rule is about to be removed, so it never goes without a word. */
function leaving(entry: HeldCapture): string {
  return entry.removeAfter === undefined
    ? ""
    : ` It is removed on ${entry.removeAfter.slice(0, 10)} unless it is stored first.`;
}

function heldItem(entry: HeldCapture): CapturedDecisionAttentionItemV1 {
  const heldKind = entry.kind === "decision" ? "decision" : "cross_check_disagreement";
  return {
    schemaVersion: 1,
    kind: "captured_decision",
    itemId: `captured_decision_${entry.captureId}`,
    state: "lervo_debt",
    heldKind,
    captureId: entry.captureId,
    captureSource: entry.source,
    title: entry.title,
    capturedAt: entry.capturedAt,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction:
      heldKind === "decision"
        ? `Lervo debt: this owner decision could not be grounded as a canonical rule, so the knowledge resident has not documented it yet. Clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.`
        : entry.kind === "owner_words_unmatched" && entry.restates !== undefined
          ? `Lervo debt: the knowledge resident restated owner rule ${entry.restates} from its owner's words and the document sections it cites as they are now, and the restatement was not stored (${(entry.reasonIds ?? []).join(", ")}). The rule stays in force as it is. Read the restatement with lervo knowledge instruction capture and the rule with lervo knowledge rules show ${entry.restates}; restate it through lervo knowledge instruction intake or retire it, then clear this with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
          : entry.reasonIds?.includes(RULE_TEXT_INVALID) === true
            ? `Lervo debt: the text captured for this owner rule is too long for one rule (${RULE_TEXT_INVALID}), so it is not in force. Read it with lervo knowledge instruction capture, record it as shorter rules with lervo knowledge instruction intake, then clear this with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
            : entry.kind === "owner_words_unmatched"
              ? `Lervo debt: an agent submitted this rule, and the owner's words did not confirm it (${(entry.reasonIds ?? []).join(", ")}), so it is not in force. Read it with lervo knowledge instruction capture. If the owner states it, record it with their sentences in ownerWords; otherwise clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
              : `Lervo debt: the independent cross-check rejected this captured rule, so it was not stored. A later owner turn that states it again is captured again; clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.`,
  };
}

function blockedItem(blocked: {
  since: string;
  queuedCount: number;
}): InstructionCaptureBlockedAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "instruction_capture_blocked",
    itemId: "instruction_capture_blocked_knowledge_authority_unavailable",
    state: "lervo_debt",
    reasonCode: "knowledge_authority_unavailable",
    queuedCount: blocked.queuedCount,
    since: blocked.since,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction:
      "Lervo debt: owner turns on this host wait for assessment because it has no active knowledge convergence delegation for its provider. Explicitly submitted owner rules stay queued until assessed; other queued turns expire after 24 hours.",
  };
}

function droppedWordsItem({ count, since }: DroppedOwnerWords): OwnerWordsDroppedAttentionItemV1 {
  const one = count === 1;
  return {
    schemaVersion: 1,
    kind: "owner_words_dropped",
    itemId: "owner_words_dropped",
    state: "informational",
    count,
    since,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: `${count} of your messages ${one ? "was" : "were"} not used to learn your rules, because Lervo could not tell whether the agent got ${one ? "it" : "them"}. If one of them set a rule that still holds, say it again.`,
  };
}

function terminalTextsItem(texts: UnreadTerminalTexts): TerminalTextsUnreadAttentionItemV1 {
  const { count, since } = texts;
  return {
    schemaVersion: 1,
    kind: "terminal_texts_unread",
    itemId: "terminal_texts_unread",
    state: "informational",
    count,
    since,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: `${count} ${count === 1 ? "text" : "texts"} given to sessions in a terminal ${count === 1 ? "was" : "were"} read for no rule, because nothing proves who wrote ${count === 1 ? "it" : "them"}. Rules come from what the owner writes in the app.`,
  };
}

/** ADR-0561: each capture item is the knowledge resident's debt; none waits for the owner. */
export function instructionCaptureStep(
  item:
    | DurableInstructionCandidateAttentionItemV1
    | CapturedDecisionAttentionItemV1
    | CitedSectionDivergedAttentionItemV1
    | InstructionCaptureBlockedAttentionItemV1
    | TerminalTextsUnreadAttentionItemV1
    | OwnerTurnsTooLongAttentionItemV1
    | OwnerTurnsUnreadAttentionItemV1
    | OwnerWordsDroppedAttentionItemV1,
) {
  const actor = KNOWLEDGE_RESIDENT_ACTOR;
  switch (item.kind) {
    case "durable_instruction_candidate":
      return {
        actor,
        waitingSince: item.createdAt ?? null,
        recommendation: "Apply the stored owner rule in the next cycle",
        inspectCommand: `lervo knowledge instruction status ${item.candidateId}`,
      };
    case "captured_decision":
      return {
        actor,
        waitingSince: item.capturedAt,
        recommendation:
          item.heldKind === "decision"
            ? "Document the owner decision once it can be grounded as a canonical rule"
            : "Keep the rejected rule as debt until the owner states it again",
        inspectCommand: "lervo knowledge instruction capture",
      };
    case "cited_section_diverged":
      return citedSectionDivergedStep(item);
    case "instruction_capture_blocked":
      return {
        actor,
        waitingSince: item.since,
        recommendation: "Assess queued owner turns once a convergence delegation is active",
        inspectCommand: "lervo knowledge convergence doctor --json",
      };
    default:
      return {
        actor,
        waitingSince: item.since,
        recommendation:
          item.kind === "terminal_texts_unread"
            ? "None: rules come from what the owner writes in the app"
            : item.kind === "owner_turns_too_long"
              ? "None: an agent quotes a kept turn through intake; the owner repeats an unkept rule shorter"
              : item.kind === "owner_turns_unread"
                ? OWNER_TURNS_UNREAD_RECOMMENDATION
                : "None: the owner writes a rule again in the app if it still holds",
        inspectCommand: "lervo application attention --json",
      };
  }
}

/** Maps candidates, held items, and a missing delegation to the ADR-0467 attention kinds. */
export function instructionCaptureAttentionItems(
  input: InstructionCaptureAttentionInput,
): OperatingAttentionItemV1[] {
  return [
    ...input.candidates.map((candidate) => candidateItem(candidate, input)),
    ...input.held.map(heldItem),
    ...citedSectionDivergedItems(input.citedDiverged, input.applied.rules),
    ...(input.authorityBlocked === undefined || input.authorityBlocked === null
      ? []
      : [blockedItem(input.authorityBlocked)]),
    ...(input.terminalTexts == null ? [] : [terminalTextsItem(input.terminalTexts)]),
    ...(input.droppedWords == null ? [] : [droppedWordsItem(input.droppedWords)]),
    ...(input.longTurns == null ? [] : [ownerTurnsTooLongItem(input.longTurns)]),
    ...(input.unreadTurns == null ? [] : [ownerTurnsUnreadItem(input.unreadTurns)]),
    ...captureSourceAttentionItems(input.unreadSources ?? []),
  ];
}

/**
 * The compact prompt lines: pending owner-rule work, and the applied owner rules every provider
 * must follow. Titles are normalized rule titles from reviewed files, never prompt text.
 */
export function instructionCaptureCompactLines(
  input: InstructionCaptureAttentionInput,
  includeAppliedRules = true,
): string[] {
  const lines: string[] = [];
  if (input.authorityBlocked !== undefined && input.authorityBlocked !== null)
    lines.push(
      `Instruction capture (Lervo debt, no owner action): ${input.authorityBlocked.queuedCount} owner turn${input.authorityBlocked.queuedCount === 1 ? "" : "s"} wait for assessment on this host because it has no knowledge convergence delegation.`,
    );
  const captured = input.candidates.filter((candidate) => candidate.captureSource !== undefined);
  const held = input.candidates.filter((candidate) =>
    heldAtLimit(candidate.candidateId, input),
  ).length;
  const upgradeHeld = input.candidates.filter((candidate) =>
    heldForUpgrade(candidate.candidateId, input),
  ).length;
  const leavingCount = input.held.filter((entry) => entry.removeAfter !== undefined).length;
  if (input.candidates.length > 0 || input.held.length > 0) {
    const where =
      input.applyElsewhere === undefined
        ? "automatic apply"
        : `automatic apply on ${ownerHost(input)}`;
    const parts = [
      ...(input.candidates.length === 0
        ? []
        : [
            `${input.candidates.length === 1 ? "1 instruction candidate awaits" : `${input.candidates.length} instruction candidates await`} ${where} (${captured.length} captured from owner turns${held === 0 ? "" : `; ${held} held, not in force, because the owner-rule folder is at its limit of ${input.capacity!.limit}`}${upgradeHeld === 0 ? "" : `; ${upgradeHeld} held, not in force, until this checkout upgrades (lervo upgrade)`}): ${input.candidates
              .slice(0, 3)
              .map((candidate) => candidate.instruction.title ?? candidate.ruleId)
              .join("; ")}`,
          ]),
      ...(input.held.length === 0
        ? []
        : [
            `${input.held.length} held decision${input.held.length === 1 ? "" : "s"} or rejected rule${input.held.length === 1 ? "" : "s"} as Lervo debt, not in force${leavingCount === 0 ? "" : ` (${leavingCount} removed within seven days unless stored)`}`,
          ]),
    ];
    lines.push(
      boundedAttentionLine(
        `Instruction capture: ${parts.join("; ")}. Details: lervo knowledge instruction status and lervo knowledge instruction capture.`,
      ),
    );
  }
  lines.push(...captureSourceCompactLines(input.unreadSources ?? []));
  if (includeAppliedRules && input.applied.unreadable === true && input.applied.inStore === true)
    lines.push(
      "Applied owner rules: the Lervo store could not be read, so none is listed here. Delivery reads the same store; `lervo knowledge rules` tries again.",
    );
  if (includeAppliedRules && input.applied.rules.length > 0) {
    const more = input.applied.totalCount - input.applied.rules.length;
    lines.push(
      boundedAttentionLine(
        `Applied owner rules (follow them; full text ${input.applied.inStore === true ? "with `lervo knowledge rules show <rule-id>`" : "in docs/instructions/generated/"}): ${input.applied.rules
          .map((rule) => rule.title)
          .join("; ")}${more > 0 ? `; +${more} more` : ""}.`,
      ),
    );
  }
  return lines;
}
