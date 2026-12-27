// ADR-0968 and ADR-1018: how a break of written text is said to the agent that must act on it, and
// the ways it may answer. A denied call and a held turn end say the same.
import type { WrittenBreak } from "@lervo/repository-knowledge-runtime";

import { OWNER_RULE_MAY_HAVE_ENDED, type OwnerRuleStanding } from "./ended-owner-rules.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { brokenCount, sentenceStart, subjectName } from "./turn-subject-words.js";

/** How much of a commit's hash names it to a reader. */
const SHORT_HASH = 9;

/** What an agent does with a break it was told of. */
const WRITTEN_BREAK_WAYS =
  'Correct each one and commit it; a line you remove or reword needs no answer. For one you do not correct, or whose words must stand though the break is gone, run `lervo knowledge rules answer <break-id>` with one of: `--not-a-break "<why the rule, or a document it names, allows it>"`, `--corrected "<how>"`, or `--later <work record id>` for an open record that holds the correction. Add `--see <path>` for a file that shows it, or `--rule <rule-id>` for another owner rule that requires what the line does. A session that did not write the text reviews the answer against the rule and the documents it names, and any rule you named. That nearby code is written the same way is no reason.';

const SAID = {
  denied: (count: string) =>
    `Lervo (ADR-0968) denied this one call: text committed in this checkout breaks ${count}.`,
  callRuns: "Do it now, in this turn. Then make this call as you meant to; it runs.",
  unanswered:
    "Lervo (ADR-1018): these committed lines were sent back to this checkout as breaks of owner rules. They still stand, and nothing was said of them.",
  more: (count: number) => `${count} more are asked about at a later turn's end.`,
  unchecked: (kind: string) =>
    `written_breaks_unchecked (${kind}): Lervo could not check whether this checkout still holds told breaks of owner rules that nothing was said of. The next turn's end checks once more. \`lervo knowledge rules violations\` lists every told break; correct or answer those of this checkout.`,
} as const;

type StandingOf = (ruleId: string) => OwnerRuleStanding;

/** Why a break is told once more; empty the first time. */
function toldAgainBecause({ tellAgain, upheld }: WrittenBreak): string {
  if (tellAgain === "record_closed")
    return " Told once more: the work record that held it has closed, and the line still stands.";
  if (upheld === undefined) return "";
  if (upheld.kind === "changed")
    return ` The line was changed since, and a review found that the place still breaks the rule: ${upheld.reason}`;
  return ` An earlier answer was reviewed and the place still breaks the rule: ${upheld.reason}`;
}

/** One break: its rule, its place, and why, under the ID an answer names. */
function writtenBreakWords(item: WrittenBreak, standing: OwnerRuleStanding): string {
  const ended = standing === "unknown" ? ` ${OWNER_RULE_MAY_HAVE_ENDED}` : "";
  return `[${item.id}] ${sentenceStart(subjectName(item.ruleId))}: "${item.rule}"${ended} In ${item.path}, commit ${item.commit.slice(0, SHORT_HASH)}: "${item.quote}". Why: ${item.reason}${toldAgainBecause(item)}`;
}

/** Why a call is denied: what to correct, and how to answer for what is not corrected. */
export function writtenDenial(breaks: readonly WrittenBreak[], standing: StandingOf): string {
  return [
    SAID.denied(brokenCount(breaks.map(({ ruleId }) => ruleId))),
    ...breaks.map((item) => writtenBreakWords(item, standing(item.ruleId))),
    WRITTEN_BREAK_WAYS,
    SAID.callRuns,
  ].join(" ");
}

/** What a held turn end asks: an answer for each told break that still stands. */
export function unansweredBlock(
  asked: readonly WrittenBreak[],
  more: number,
  standing: StandingOf,
): string {
  return [
    SAID.unanswered,
    ...asked.map((item) => `- ${writtenBreakWords(item, standing(item.ruleId))}`),
    ...(more === 0 ? [] : [SAID.more(more)]),
    WRITTEN_BREAK_WAYS,
  ].join("\n");
}

/** A look for unanswered breaks that did not finish: said, never passed as none (rule_71ba2fb3). */
export const uncheckedWrittenBreaks = (error: unknown): string =>
  SAID.unchecked(failedOpenReplayKind(error));
