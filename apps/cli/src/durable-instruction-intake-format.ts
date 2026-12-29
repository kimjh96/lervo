import { messageText } from "@lervo/message-catalog";
import {
  instructionHeldSentence,
  type GeneratedInstructionCapacity,
} from "@lervo/repository-knowledge-runtime";

import { correctionNextSteps } from "./durable-instruction-correction.js";
import { formatIntakeEnforcement } from "./durable-instruction-enforcement.js";
import type { DurableInstructionIntakeResult } from "./durable-instruction-intake.js";
import { ALREADY_STATED_FROM_SAME_WORDS } from "./durable-instruction-intake-outcomes.js";
import { quoteRefusalSentence } from "./durable-instruction-owner-words.js";
import { formatIntakeScope } from "./durable-instruction-scope.js";
import { returnedPartValues } from "./knowledge-rule-parts-format.js";

/** What one intake says to the person or agent that ran it; it reads and changes nothing. */
export function formatIntake(
  result: DurableInstructionIntakeResult,
  fullFolder: GeneratedInstructionCapacity | null,
): string {
  const reasons = `reasons: ${result.reasonIds.join(", ") || "none"}`;
  if (result.reasonIds.includes(ALREADY_STATED_FROM_SAME_WORDS))
    return `Stored no new rule: ${result.ruleId}, from the same message, already states this one${result.status === "stored" ? " and waits to be applied" : ""}.\nrule: ${result.ruleId}\ntarget: ${result.targetPath}\n${reasons}\n`;
  if (result.status === "applied" || result.status === "current" || result.status === "stored") {
    const replaced =
      result.replacedPaths.length === 0 ? "" : `replaced: ${result.replacedPaths.join(", ")}\n`;
    const partly =
      result.partlyReplacedPaths.length === 0
        ? ""
        : `${messageText("ownerRule.intake.partlyReplaced", { paths: result.partlyReplacedPaths.join(", ") })}\n`;
    // Issue #830: a rule the classifier called replaced stays unless the conflict check found
    // this rule reverses or repeats it (ADR-0782); each kept rule says why.
    const why = result.heldReplacementKept.map((kept) => `${kept.ruleId} ${kept.reason}`);
    const held =
      result.heldReplacementPaths.length === 0
        ? ""
        : `kept, not named as replaced: ${result.heldReplacementPaths.join(", ")}${why.length === 0 ? "" : ` (conflict check: ${why.join(", ")})`}; retire one with lervo knowledge instruction retire <rule-id>\n`;
    const returned = result.returnedParts
      .map((entry) => `${messageText("ownerRule.intake.returned", returnedPartValues(entry))}\n`)
      .join("");
    const commit = result.commitHash === null ? "" : `commit: ${result.commitHash}\n`;
    const state =
      fullFolder !== null && result.candidate !== null
        ? `Stored the owner rule as candidate ${result.candidate.candidateId}. ${instructionHeldSentence(fullFolder, result.candidate.candidateId)}`
        : result.status === "stored"
          ? "Stored the owner rule; the knowledge resident applies it on the convergence owner."
          : `Stored the owner rule (${result.status}).`;
    return `${state}\nrule: ${result.ruleId}\ntarget: ${result.targetPath}\n${replaced}${partly}${returned}${held}${commit}${formatIntakeScope(result.scope)}${formatIntakeEnforcement(result.enforcement, result.ruleId)}fidelity: ${result.fidelity}\n${reasons}\n${correctionNextSteps(result.reasonIds)}Undo with lervo knowledge instruction retire ${result.ruleId}.\n`;
  }
  if (result.status === "queued" && result.reasonIds.includes("held_rules_full"))
    return `Not in force: the owner's words did not confirm this rule, and it waits for room among the held rules.\ncapture: ${result.captureId}\n${reasons}\nIt takes the place of a held rule you clear with lervo knowledge instruction capture --dismiss <capture-id>.\n`;
  if (result.status === "queued")
    return `The owner rule waits in the private capture queue; the knowledge resident retries it until it is stored.\ncapture: ${result.captureId}\n${reasons}\n`;
  if (result.status === "held") {
    const partial = result.reasonIds.includes("owner_words_partial")
      ? `${quoteRefusalSentence("owner_words_partial")}\n`
      : correctionNextSteps(result.reasonIds);
    return `Held, not in force: the owner's words do not confirm this rule, so it was not stored.\ncapture: ${result.captureId}\n${reasons}\n${partial}Tell the owner it is held. Quote the owner's sentences that state it, word for word, in ownerWords; or clear it with lervo knowledge instruction capture --dismiss ${result.captureId}.\n`;
  }
  // ADR-0710: a held-capture review closed this text before; it is not held again.
  const closedBy = result.reasonIds.find(
    (reason) => reason.startsWith("covered_by:") || reason === "feature_decision_not_rule",
  );
  if (result.status === "not_stored" && closedBy !== undefined && result.captureId !== null)
    return `Not stored: a review closed this rule before (${closedBy}), so it is not held again.\ncapture: ${result.captureId}\n${reasons}\nIf that close was wrong, bring it back with lervo knowledge instruction capture --reopen ${result.captureId}.\n`;
  const quote = result.reasonIds.some((reason) => reason.startsWith("owner_words_"))
    ? "An agent records an owner rule only with the owner's own sentences: quote them word for word in ownerWords, from a message the owner wrote in this project in the last seven days.\n"
    : "";
  const cited = result.reasonIds.some((reason) => reason.startsWith("cited_section"))
    ? "Each entry of citedSections names a Markdown file by its repository path and one of its headings, by its text or as Parent > Child; together the sections stay within 12 KiB. Submit it again once they do.\n"
    : "";
  return `Durable instruction intake: ${result.status}\n${reasons}\nNo repository instruction was stored.\n${quote}${cited}${correctionNextSteps(result.reasonIds)}`;
}
