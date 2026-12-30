// ADR-0968, ADR-1020, and ADR-1041: how a break of written text is said to the agent that must act on
// it, and the ways it may answer. A denied call, a held turn end, and the command that lists the open
// breaks say the same.
import type { OpenWrittenBreaks, WrittenBreak } from "@lervo/repository-knowledge-runtime";

import { OWNER_RULE_MAY_HAVE_ENDED, type OwnerRuleStanding } from "./ended-owner-rules.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { brokenCount, sentenceStart, subjectName } from "./turn-subject-words.js";

/** How much of a commit's hash names it to a reader. */
const SHORT_HASH = 9;

/** What an agent does with a break it was told of. */
const WRITTEN_BREAK_WAYS =
  'Correct each one and commit it; a line you remove or reword needs no answer. For one you do not correct, or whose words must stand though the break is gone, run `lervo knowledge rules answer <break-id>` with one of: `--not-a-break "<why the rule, or a document it names, allows it>"`, `--corrected "<how>"`, or `--later <work record id>` for an open record that holds the correction. When the correction stands on another branch, add `--in <commit>` to `--corrected`: the review reads the file there. Add `--see <path>` for a file that shows it, or `--rule <rule-id>` for another owner rule that requires what the line does. A session that did not write the text reviews the answer against the rule and the documents it names, and any rule you named. That nearby code is written the same way is no reason.';

/** Names what an answer had no room for. */
const LIST_COMMAND = "`lervo knowledge rules breaks`";

const SAID = {
  denied: (places: number, rules: string) =>
    `Lervo (ADR-0968) denied this one call: text committed in this checkout breaks ${rules} in ${places} ${places === 1 ? "place" : "places"}.`,
  leftOut: (count: number) =>
    `${count} more did not fit here. ${LIST_COMMAND} names them; no later call is denied for them.`,
  callRuns: "Do it now, in this turn. Then make this call as you meant to; it runs.",
  unanswered:
    "Lervo (ADR-1020): these committed lines break owner rules, as Lervo's check of the commits found. They still stand, and nothing was said of them.",
  elsewhereAsked: (root: string) => `In the checkout ${root}, which this turn has left:`,
  removedAsked: (root: string) =>
    `In the checkout ${root}, which was removed; the branches named below still hold the lines:`,
  more: (count: number) =>
    `${count} more are asked about at a later turn's end. ${LIST_COMMAND} names them now.`,
  open: (count: number) =>
    `${count} told breaks of owner rules in this checkout's commits have no answer and were not seen corrected.`,
  onlyCounted: "Told only as a number so far.",
  elsewhere: (count: number) =>
    `${count} more are on commits that neither this checkout nor a branch Lervo could read holds, so their lines were not looked for.`,
  untold: (count: number) =>
    `${count} more were found and not told yet; a tool call where their commit is checked out tells them.`,
  unchecked: (kind: string) =>
    `written_breaks_unchecked (${kind}): Lervo could not check whether the session's checkouts still hold breaks of owner rules that nothing was said of. The next turn's end checks once more. \`lervo knowledge rules violations\` lists every told break; correct or answer those of your checkouts.`,
  unsettled: (kind: string) =>
    `written_breaks_unsettled (${kind}): Lervo could not look at, or record, how some breaks of owner rules in the session's checkouts stand after this turn. The next turn's end looks again.`,
} as const;

type StandingOf = (ruleId: string) => OwnerRuleStanding;

/** Why a break is told once more; empty the first time. */
function toldAgainBecause({ tellAgain, upheld }: WrittenBreak): string {
  if (tellAgain === "record_closed")
    return " Told once more: no open work record holds it any more, and the line still stands.";
  if (upheld === undefined) return "";
  if (upheld.kind === "changed")
    return ` The line was changed since, and a review found that the place still breaks the rule: ${upheld.reason}`;
  return ` An earlier answer was reviewed and the place still breaks the rule: ${upheld.reason}`;
}

/** One break under its rule: the ID an answer names, its place, and why. */
const placeWords = (item: WrittenBreak): string =>
  `- [${item.id}] In ${item.path}, commit ${item.commit.slice(0, SHORT_HASH)}${item.branch === null ? "" : ` on branch ${item.branch}`}: "${item.quote}". Why: ${item.reason}${toldAgainBecause(item)}`;

/** `breaks` under their rules, in the order each rule first comes. */
function byRule(breaks: readonly WrittenBreak[]): WrittenBreak[][] {
  const groups = new Map<string, WrittenBreak[]>();
  for (const item of breaks) groups.set(item.ruleId, [...(groups.get(item.ruleId) ?? []), item]);
  return [...groups.values()];
}

/** The same for a list the agent asked for, which says of each whether a denied call named it. */
const listedPlaceWords = (item: WrittenBreak): string =>
  item.leftOut === true ? `${placeWords(item)} ${SAID.onlyCounted}` : placeWords(item);

/** The breaks as lines: each rule's text once, then every place that breaks it, as `place` says it. */
function writtenBreakLines(
  breaks: readonly WrittenBreak[],
  standing: StandingOf,
  place: (item: WrittenBreak) => string = placeWords,
): string[] {
  return byRule(breaks).flatMap((places) => {
    const { ruleId, rule } = places[0]!;
    const ended = standing(ruleId) === "unknown" ? ` ${OWNER_RULE_MAY_HAVE_ENDED}` : "";
    return [`${sentenceStart(subjectName(ruleId))}: "${rule}"${ended}`, ...places.map(place)];
  });
}

/** What a denied call says, and the breaks it had no room to name. */
export interface WrittenDenial {
  text: string;
  leftOut: ReadonlySet<string>;
}

/**
 * Why a call is denied: what to correct, and how to answer for what is not corrected. It names as
 * many breaks as `room` characters hold, one at least, and counts the rest beside the command that
 * lists them (ADR-1041).
 */
export function writtenDenial(
  breaks: readonly WrittenBreak[],
  standing: StandingOf,
  room: number,
): WrittenDenial {
  const ordered = byRule(breaks).flat();
  const denied = SAID.denied(
    ordered.length,
    brokenCount([...new Set(ordered.map(({ ruleId }) => ruleId))]),
  );
  const naming = (count: number) =>
    [
      denied,
      ...writtenBreakLines(ordered.slice(0, count), standing),
      ...(count === ordered.length ? [] : [SAID.leftOut(ordered.length - count)]),
      WRITTEN_BREAK_WAYS,
      SAID.callRuns,
    ].join("\n");
  let named = ordered.length;
  while (named > 1 && naming(named).length > room) named -= 1;
  return { text: naming(named), leftOut: new Set(ordered.slice(named).map(({ id }) => id)) };
}

/** The breaks of one checkout that a held turn end names. */
export interface AskedCheckout {
  readonly root: string;
  readonly removed: boolean;
  readonly breaks: readonly WrittenBreak[];
  readonly standing: StandingOf;
}

/** What a held turn end asks: an answer for each break that still stands, `here` or elsewhere. */
export function unansweredBlock(
  here: string,
  asked: readonly AskedCheckout[],
  more: number,
): string {
  return [
    SAID.unanswered,
    ...asked
      .filter(({ breaks }) => breaks.length > 0)
      .flatMap(({ root, removed, breaks, standing }) => [
        ...(root === here ? [] : [removed ? SAID.removedAsked(root) : SAID.elsewhereAsked(root)]),
        ...writtenBreakLines(breaks, standing),
      ]),
    ...(more === 0 ? [] : [SAID.more(more)]),
    WRITTEN_BREAK_WAYS,
  ].join("\n");
}

/** What `lervo knowledge rules breaks` prints. */
export function openBreaksText(
  { open, elsewhere, untold }: OpenWrittenBreaks,
  standing: StandingOf,
): string {
  return [
    SAID.open(open.length),
    ...writtenBreakLines(open, standing, listedPlaceWords),
    ...(elsewhere === 0 ? [] : [SAID.elsewhere(elsewhere)]),
    ...(untold === 0 ? [] : [SAID.untold(untold)]),
    ...(open.length === 0 ? [] : [WRITTEN_BREAK_WAYS]),
  ].join("\n");
}

/** A look for unanswered breaks that did not finish: said, never passed as none (rule_71ba2fb3). */
export const uncheckedWrittenBreaks = (error: unknown): string =>
  SAID.unchecked(failedOpenReplayKind(error));

/** A look after a turn's end that did not finish, for the hook's error output. */
export const unsettledWrittenBreaks = (error: unknown): string =>
  SAID.unsettled(failedOpenReplayKind(error));
