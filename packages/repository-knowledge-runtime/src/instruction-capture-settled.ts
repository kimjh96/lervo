import { RULE_TEXT_INVALID } from "@lervo/repository-knowledge";

import { exchangeMembers } from "./instruction-capture-exchange.js";
import { holdSettledRule, type ProposedOwnerRule } from "./instruction-capture-held-rule.js";
import {
  removeQueuedInstructionCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { markRestatementHeld, restatementHoldReason } from "./instruction-capture-restatement.js";
import type { settleInstructionCapture } from "./instruction-capture-settlement.js";
import { isCoveredRuleUnknown, type InstructionCaptureState } from "./instruction-capture-state.js";

/** How a settled turn leaves the queue: removed or held, and what the state keeps of it. */

/** Why a rule the check or the owner's words did not bear out is held. */
const CROSS_CHECK_DISAGREED = "cross_check_disagreed";
const OWNER_WORDS_STATE_NO_RULE = "owner_words_state_no_rule";

type SettledOutcome = Exclude<
  Awaited<ReturnType<typeof settleInstructionCapture>>,
  { deferred: string }
>;

/** A turn whose rule another one from the same words states is covered by it (ADR-0979). */
export function outcomeName(outcome: SettledOutcome): string {
  if (typeof outcome !== "object") return outcome;
  return "unfit" in outcome ? "unfit_text" : "covered";
}

/** What the state keeps of one settled turn, or of one whose attempts are spent. */
export function assessedEntry(
  captureId: string,
  outcome: SettledOutcome | null,
  now: Date,
): InstructionCaptureState["assessed"][number] {
  return {
    captureId,
    at: now.toISOString(),
    ...(isCoveredRuleUnknown(outcome) ? { coveredUnknown: outcome } : {}),
    ...(typeof outcome === "object" && outcome !== null && "statedBy" in outcome
      ? { statedBy: outcome.statedBy }
      : {}),
  };
}

/**
 * A turn whose rule does not fit one, as the submitted rule it is held as, so it waits for room as
 * one does. A rule an agent submitted keeps the text it was submitted with; a restatement does not,
 * because that text is the rule it restates.
 */
function unfitCapture(
  capture: QueuedInstructionCapture,
  unfit: ProposedOwnerRule,
): QueuedInstructionCapture {
  const submitted = capture.restates === undefined ? capture.proposedRule : undefined;
  return { ...capture, retained: true, proposedRule: submitted ?? unfit };
}

/**
 * Removes a settled turn. An agent's rule that the owner's words, read alone, do not state, such as
 * an approval of what the agent proposed, is held first: not stored, and never dropped without a word.
 */
export async function removeSettledCapture(
  root: string,
  capture: QueuedInstructionCapture,
  settled: SettledOutcome | null,
  now: Date,
): Promise<void> {
  const outcome = settled === null ? null : outcomeName(settled);
  const reasonId =
    outcome === "rejected"
      ? CROSS_CHECK_DISAGREED
      : outcome === "ignored" || outcome === "personal_preference"
        ? OWNER_WORDS_STATE_NO_RULE
        : outcome === "unfit_text"
          ? RULE_TEXT_INVALID
          : restatementHoldReason(outcome);
  // ADR-0809: a restatement that was not stored leaves its reason on the rule it restates.
  if (outcome !== null) await markRestatementHeld(root, capture, { outcome, reasonId });
  const unfit = typeof settled === "object" && settled !== null && "unfit" in settled;
  if (unfit) await holdSettledRule(root, unfitCapture(capture, settled.unfit), reasonId!, now);
  else if (reasonId !== null && capture.retained === true)
    await holdSettledRule(root, capture, reasonId, now);
  else await removeQueuedInstructionCapture(root, capture.captureId);
  // The exchange settled as one: its earlier messages need no assessment of their own.
  for (const member of exchangeMembers(capture))
    await removeQueuedInstructionCapture(root, member.captureId);
}
