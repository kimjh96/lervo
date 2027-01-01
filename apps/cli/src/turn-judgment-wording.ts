// The words the turn-judgment reports show people: `lervo knowledge rules violations` and the
// operating-attention items made from the same record. A failure starts with its code.
import type { UncheckedCorrectionV1, UncheckedLaterWordsV1 } from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

const NO_AGENT = "no agent";

/** How a report names the agent of a turn, also when the turn's session is no agent's. */
export function turnAgentName(agentId: string | null): string {
  return agentId ?? NO_AGENT;
}

export const RULE_VIOLATIONS_TEXT = {
  rulesUnreadable:
    "rules_unreadable: The rules could not be read, so no violation is shown as counted only; a language break may show as awaiting a hold that never comes.",
  perRule: "Per rule (kept · violated · cleared · not judgeable · unchecked):",
  noViolations: "No confirmed violations.",
  violations: "Confirmed violations:",
  laterWordsUnchecked: "Written after another check held the turn, and not judged:",
  deliveriesUnreadable:
    "rule_deliveries_unreadable: Rule deliveries could not be read, so how each rule reached its session is unknown.",
  deliveries: "Rule deliveries (ADR-0853):",
} as const;

/** What turns another check held wrote after it, when no judgment read those words (ADR-1016). */
function laterWordsSentence(turns: readonly UncheckedLaterWordsV1[], maximumNamed: number): string {
  if (turns.length === 0) return "";
  const named = turns
    .slice(0, maximumNamed)
    .map((turn) => `${turnAgentName(turn.agentId)} at ${turn.at}: ${turn.reason}`)
    .join("; ");
  const older = turns.length > maximumNamed ? "; and older ones" : "";
  const [subject, held] = turns.length === 1 ? ["turn", "it"] : ["turns", "them"];
  return ` ${turns.length} ${subject} wrote on after another check held ${held}, and no judgment reached those words (${named}${older}); whether they kept the rules is unknown.`;
}

export const SEND_BACKS_UNREADABLE =
  " Lervo could not read the send-back records, so how many breaks went back at a tool call is unknown.";

const SEND_BACK_STORE_UNUSABLE = "send_back_store_unusable";

/** ADR-1217: the one file whose damage keeps every session of the project from its send-backs. */
export function sendBackStoreUnusableText(path: string): string {
  return ` ${SEND_BACK_STORE_UNUSABLE}: ${messageText("ownerRules.sendBackStore.unusable", { path })}`;
}

/** The step that puts it right. */
export function sendBackStoreUnusableNext(path: string): string {
  return messageText("ownerRules.sendBackStore.next", { path });
}

/** What the day's send-back records leave out of every agent's count (ADR-0945). */
export function uncountedSendBacksText(input: {
  unattributed: number;
  unreadable: number;
  mayBeCut: boolean;
}): string {
  const { unattributed, unreadable, mayBeCut } = input;
  const [breaks, name, it] =
    unattributed === 1 ? ["break", "names", "it"] : ["breaks", "name", "them"];
  const [records, they] = unreadable === 1 ? ["record", "it"] : ["records", "they"];
  return [
    unattributed === 0
      ? ""
      : ` ${unattributed} ${breaks} recorded to send back at a tool call ${name} no agent, so no agent's item counts ${it}.`,
    unreadable === 0
      ? ""
      : ` ${unreadable} session send-back ${records} could not be read, so what ${they} sent back is unknown.`,
    mayBeCut
      ? " The send-back records reached the most they keep, so older ones of the day may be missing."
      : "",
  ].join("");
}

/** What turns sent back wrote as a correction, when no judgment read it. */
function correctionsSentence(
  corrections: readonly UncheckedCorrectionV1[],
  maximumNamed: number,
): string {
  if (corrections.length === 0) return "";
  const named = corrections
    .slice(0, maximumNamed)
    .map(
      (correction) =>
        `${turnAgentName(correction.agentId)} at ${correction.at} for ${correction.ruleIds.join(", ")}: ${correction.reason}`,
    )
    .join("; ");
  const older = corrections.length > maximumNamed ? "; and older ones" : "";
  const were = corrections.length === 1 ? "turn was" : "turns were";
  return ` ${corrections.length} ${were} sent back and no judgment reached the correction (${named}${older}); none counts as put right.`;
}

/** The instruction of `rule_compliance_unchecked`. */
export function uncheckedTurnsInstruction(input: {
  unchecked: number;
  unjudged: number;
  unrecorded: number;
  /** Since the oldest turn the resident still has to judge ended; null when there is none. */
  oldestWaitedHours: number | null;
  corrections: readonly UncheckedCorrectionV1[];
  laterWords: readonly UncheckedLaterWordsV1[];
  maximumNamed: number;
  /** What the send-back records leave uncounted, in one of the sentences above. */
  uncounted: string;
}): string {
  const { unchecked, unjudged, unrecorded, oldestWaitedHours, maximumNamed } = input;
  const waited =
    oldestWaitedHours === null
      ? ""
      : ` The oldest turn the knowledge resident still has to judge ended ${oldestWaitedHours} h ago.`;
  return `${unchecked} ${unchecked === 1 ? "turn is" : "turns are"} not yet judged against the owner rules, ${unjudged} went unjudged in the last day, and ${unrecorded} could not be recorded.${waited} None counts as kept: each session's next Stop and the knowledge resident's next cycles judge the unchecked ones, while turns run too.${correctionsSentence(input.corrections, maximumNamed)}${laterWordsSentence(input.laterWords, maximumNamed)}${input.uncounted} See \`lervo knowledge rules violations\`.`;
}
