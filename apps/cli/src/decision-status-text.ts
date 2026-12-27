// ADR-0995: every sentence about a branch check that did not finish. The code comes first.
import type {
  DecisionStatusFailureCode,
  UnfinishedStatusCheck,
  UnreadableStatusCheck,
} from "./decision-status-unfinished.js";

export interface DecisionStatusFailure {
  code: DecisionStatusFailureCode;
  reason: string;
}

const UNKNOWN =
  "Whether this branch carries code for a decision record that still says `proposed` is unknown.";
const LATER = "This turn's end checks it again.";
const NOT_KEPT = "Lervo could not keep it for later either.";
const BY_HAND = "Check the `Status:` line of the records this branch implements.";
const AGAIN = "Or run `lervo knowledge decisions` in this checkout to check again.";
const REMOVED = "Lervo removed the file, which only named a commit to check.";

const failed = ({ code, reason }: DecisionStatusFailure, ...next: string[]) =>
  [`[${code}] ${reason}`, UNKNOWN, ...next].join(" ");

const noLongerKept = ({ at, code, range }: UnfinishedStatusCheck) =>
  `[${code}] The check of ${range?.head ?? "an unknown commit"} from ${at} is no longer kept, and its answer stays unknown.`;

export const decisionStatusText = {
  /** The reason of a check that ran out of time. */
  outOfTime: (limitMs: number) => `It took longer than ${limitMs} ms.`,
  /** It is kept, and older ones may have made room for it. */
  kept: (failure: DecisionStatusFailure, dropped: readonly UnfinishedStatusCheck[]) =>
    [failed(failure, LATER), ...dropped.map(noLongerKept)].join("\n"),
  notKept: (failure: DecisionStatusFailure) => failed(failure, NOT_KEPT, BY_HAND),
  /** There is no checkout to keep it in, or what was kept cannot be read. */
  unanswered: (failure: DecisionStatusFailure) => failed(failure, BY_HAND),
  failedAgain: (failure: DecisionStatusFailure, at: string) =>
    failed(failure, `A push or a merge at ${at} went on.`, BY_HAND, AGAIN),
  /** The answer stands; only the next check costs more. */
  namesUnkept: (reason: string) =>
    `[decision_names_unkept] ${reason}. This check is complete, but Lervo could not keep the names of the decision records, so each check reads every file name until that file can be written.`,
  /** A kept file that holds no check says nothing to check again. */
  unreadable: ({ path, reason }: UnreadableStatusCheck) =>
    failed({ code: "decision_status_unreadable", reason: `${path}: ${reason}` }, REMOVED, BY_HAND),
};
