// ADR-0945: the attention list's words for what was sent back for a broken owner rule, by both
// paths, and for the send-backs no agent's item counts. An unknown count is said as unknown.
import type {
  OwnerRuleViolatedAttentionItemV1,
  RuleComplianceUncheckedAttentionItemV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

/** For example `sent back 6 (turn end 1, next call 5), put right 4, broken again 1, not known 1`. */
export function ownerRuleSendBackSummary(item: OwnerRuleViolatedAttentionItemV1): string {
  const { atNextCall } = item;
  const atTurnEnd = item.sentBack - (atNextCall?.sentBack ?? 0);
  const paths = [
    item.counted === true ? "never held" : `turn end ${atTurnEnd}`,
    `next call ${atNextCall?.sentBack ?? "unknown"}`,
  ].join(", ");
  return [
    `sent back ${item.sentBack}${atNextCall === null || item.heldUnnamed > 0 ? " or more" : ""} (${paths})`,
    `put right ${item.putRight}`,
    `broken again ${item.brokenAgain}`,
    `not known ${item.notKnown}`,
    ...(item.heldUnnamed === 0
      ? []
      : [`${item.heldUnnamed} more held at a turn end, for which rule not recorded`]),
    ...(atNextCall === null || atNextCall.undelivered === 0
      ? []
      : [`${atNextCall.undelivered} not yet delivered`]),
    ...(atNextCall === null || atNextCall.ruleEnded === 0
      ? []
      : [`${atNextCall.ruleEnded} not delivered, the rule ended`]),
    ...(atNextCall === null || atNextCall.covered === 0
      ? []
      : [messageText("ownerRules.promisesCovered", { count: atNextCall.covered })]),
    ...(atNextCall === null || atNextCall.foundOnlyByLineCheck === 0
      ? []
      : [`${atNextCall.foundOnlyByLineCheck} found only by the line check`]),
  ].join(", ");
}

/** What the send-back records leave uncounted, each part after a separator; empty for nothing. */
export function uncountedSendBackSummary(item: RuleComplianceUncheckedAttentionItemV1): string {
  if (item.sendBackStoreUnusable !== null)
    return ` · ${messageText("ownerRules.sendBackStore.summary", { path: item.sendBackStoreUnusable })}`;
  if (item.sendBackRecordsUnreadable === null) return " · send-back records not read";
  return [
    ...(item.sendBacksUnattributed === 0
      ? []
      : [`${item.sendBacksUnattributed} sent back for no known agent`]),
    ...(item.sendBackRecordsUnreadable === 0
      ? []
      : [`${item.sendBackRecordsUnreadable} send-back records not read`]),
    ...(item.sendBacksMayBeCut === true ? ["older send-backs may be missing"] : []),
  ]
    .map((part) => ` · ${part}`)
    .join("");
}
