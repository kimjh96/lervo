// ADR-0945: the day report's lines that say how many breaks of each rule were sent back, by a held
// `Stop` and at the next tool call, and what followed. A report written before Lervo counted them
// says so, and records that could not be read name their code; neither reads as nothing sent back.
import { messageText } from "@lervo/message-catalog";
import type {
  HeldRuleCounts,
  NextCallRuleCounts,
  OwnerRuleDayReport,
} from "@lervo/repository-knowledge-runtime";

const HEADING = "Breaks sent back (ADR-0945)";

const followed = (counts: HeldRuleCounts | NextCallRuleCounts) =>
  `put right ${counts.putRight} · broken again ${counts.brokenAgain} · not known ${counts.notKnown}`;

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** Breaks a rule's end kept from delivery. A report written before Lervo told them apart has none. */
const endedPart = ({ ruleEnded }: Partial<NextCallRuleCounts>) =>
  ruleEnded === undefined || ruleEnded === 0
    ? ""
    : ` · ${ruleEnded} not delivered, their rule ended`;

/** Promises a record opened since covers. A report written before Lervo asked them again has none. */
const coveredPart = ({ covered }: Partial<NextCallRuleCounts>) =>
  covered === undefined || covered === 0
    ? ""
    : ` · ${messageText("ownerRules.promisesCovered", { count: covered })}`;

/** The day report's send-back lines. */
export function ruleSendBackLines(section: OwnerRuleDayReport["sendBacks"]): string[] {
  if (section === undefined) return [`${HEADING}: not recorded when this report was written.`];
  if (section.status === "unreadable")
    return [`${HEADING} could not be read from the session records: ${section.reason}.`];
  const short = [
    ...(section.unreadable === 0
      ? []
      : [
          `  ${counted(section.unreadable, "session record")} could not be read, and what was sent back there is not counted.`,
        ]),
    ...(section.mayBeCut
      ? ["  The records reached the most they keep, so older send-backs of the day may be missing."]
      : []),
  ];
  if (section.rules.length === 0)
    return [`${HEADING}: none ${short.length === 0 ? "on the day" : "found"}.`, ...short];
  return [
    `${HEADING}, by rule:`,
    ...section.rules.flatMap(({ ruleId, held, nextCall }) => [
      `  ${ruleId}`,
      `    at the turn's end: ${counted(held.sentBack, "turn")} · ${followed(held)}${held.unnamed === 0 ? "" : ` · ${held.unnamed} more held, for which rule not recorded`}`,
      `    at the next tool call: ${counted(nextCall.sentBack, "break")} · ${followed(nextCall)} · not yet delivered ${nextCall.undelivered}${endedPart(nextCall)}${coveredPart(nextCall)} · ${nextCall.foundOnlyByLineCheck} in no turn judgment`,
    ]),
    ...short,
  ];
}
