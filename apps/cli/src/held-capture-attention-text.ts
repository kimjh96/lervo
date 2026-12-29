// Every sentence the attention report shows for a decision or a rule that is held, not in force.
import type { CapturedDecisionAttentionItemV1 } from "@lervo/application-contract";
import { RULE_TEXT_INVALID } from "@lervo/repository-knowledge";
import type { HeldCapture, NamedLaterRule } from "@lervo/repository-knowledge-runtime";

/** Held because the owner said something later that wins. */
const LATER_WORDS_KEPT = "later_owner_words_kept";

/** When a held item is about to be removed, so it never goes without a word. */
function leaving(entry: HeldCapture): string {
  return entry.removeAfter === undefined
    ? ""
    : ` It is removed on ${entry.removeAfter.slice(0, 10)} unless it is stored first.`;
}

const LATER_RULE_REASONS: Readonly<Record<NamedLaterRule["reason"], string>> = {
  contradicts: "contradicts it",
  would_be_replaced: "would be ended by it",
  not_compared: "was not compared with it",
};

/** ADR-1084: each later rule of the owner's that keeps a held rule out of force, one line each. */
export function heldLaterRuleLines(entry: HeldCapture): string {
  if (entry.reasonIds?.includes(LATER_WORDS_KEPT) !== true) return "";
  if (entry.laterRules === undefined || entry.laterRules.length === 0)
    return "\n  later rule: unknown; none was named";
  return entry.laterRules
    .map(
      ({ ruleId, saidAt, reason, laterText, ruleText }) =>
        `\n  later rule ${ruleId} (said ${saidAt ?? "at an unknown time"}) ${LATER_RULE_REASONS[reason]}${laterText === null ? "" : `: "${laterText}"`}${ruleText === null ? "" : `, against "${ruleText}"`}`,
    )
    .join("");
}

/** The same, as one sentence of the attention report. */
function laterRuleSentence(entry: HeldCapture): string {
  if (entry.reasonIds?.includes(LATER_WORDS_KEPT) !== true) return "";
  const ruleIds = [...new Set((entry.laterRules ?? []).map(({ ruleId }) => ruleId))];
  return ruleIds.length === 0
    ? " Which later rule of the owner's it conflicts with is unknown."
    : ` The owner's later words win: read ${ruleIds.map((id) => `lervo knowledge rules show ${id}`).join(" and ")}.`;
}

/** Why a captured item is held, and the command that clears it. */
export function heldCaptureText(
  entry: HeldCapture,
  heldKind: CapturedDecisionAttentionItemV1["heldKind"],
): string {
  return heldKind === "decision"
    ? `Lervo debt: this owner decision could not be grounded as a canonical rule, so the knowledge resident has not documented it yet. Clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
    : entry.kind === "owner_words_unmatched" && entry.restates !== undefined
      ? `Lervo debt: the knowledge resident restated owner rule ${entry.restates} from its owner's words and the document sections it cites as they are now, and the restatement was not stored (${(entry.reasonIds ?? []).join(", ")}). The rule stays in force as it is.${laterRuleSentence(entry)} Read the restatement with lervo knowledge instruction capture and the rule with lervo knowledge rules show ${entry.restates}; restate it through lervo knowledge instruction intake or retire it, then clear this with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
      : entry.reasonIds?.includes(RULE_TEXT_INVALID) === true
        ? `Lervo debt: the text captured for this owner rule is too long for one rule (${RULE_TEXT_INVALID}), so it is not in force. Read it with lervo knowledge instruction capture, record it as shorter rules with lervo knowledge instruction intake, then clear this with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
        : entry.kind === "owner_words_unmatched"
          ? `Lervo debt: an agent submitted this rule, and the owner's words did not confirm it (${(entry.reasonIds ?? []).join(", ")}), so it is not in force.${laterRuleSentence(entry)} Read it with lervo knowledge instruction capture. If the owner states it, record it with their sentences in ownerWords; otherwise clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`
          : `Lervo debt: the independent cross-check rejected this captured rule, so it was not stored. A later owner turn that states it again is captured again; clear it with lervo knowledge instruction capture --dismiss ${entry.captureId}.${leaving(entry)}`;
}
