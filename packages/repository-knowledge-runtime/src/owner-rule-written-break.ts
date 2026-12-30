// ADR-0968 and ADR-1020: one confirmed break of written text, and what became of it. A written line
// can still be corrected, unlike words already shown, so a break is followed until its line is gone,
// a review cleared it, or it is known that nothing could tell.
import type {
  OwnerRuleWrittenAnswerKind,
  OwnerRuleWrittenVerdict,
} from "@lervo/repository-knowledge";

export interface WrittenBreak {
  id: string;
  ruleId: string;
  /** The rule's text, cut as a send-back's is. */
  rule: string;
  ruleWords: string;
  path: string;
  quote: string;
  reason: string;
  commit: string;
  /** The branch its commit was made on; null for a detached HEAD. */
  branch: string | null;
  foundAt: string;
  /** When a tool call was first denied for it. */
  deliveredAt?: string;
  /** The whole lines of its file that held the quote when it was last told; absent when not read. */
  lines?: string[];
  /** Set when the answer that last told it had no room to name it, only to count it (ADR-1041). */
  leftOut?: true;
  /** When a turn's end was first held to ask about it. */
  askedAt?: string;
  /** When a delivery found that the owner had ended its rule (ADR-0955). */
  endedAt?: string;
  /** The first turn end after it was last told that could read its file. */
  turnEndedAt?: string;
  /** The first turn end after it was last told that could not. */
  unseenAt?: string;
  /** When its break was first seen gone: its line left its file, or a review found it corrected. */
  goneAt?: string;
  /** Why it is to be told once more; `record_closed`: no open work record holds it any more. */
  tellAgain?: "upheld" | "record_closed";
  /** When a tool call was last denied for it after the first time. */
  toldAgainAt?: string;
  answer?: WrittenAnswer;
  /** The review of `answer`; absent for one that needs none. */
  review?: WrittenReview;
  /** The last answer a review found to be wrong, and why. */
  upheld?: UpheldWritten;
  /** When a review first refused the agent's word that it is no break; later answers keep it. */
  disputeRefusedAt?: string;
}

/**
 * What the agent said of a break it was told of (ADR-1020). `changed` is nobody's word: the line it
 * was told of reads otherwise now, though the quoted words still stand in the file.
 */
export interface WrittenAnswer {
  kind: OwnerRuleWrittenAnswerKind | "later";
  at: string;
  /** Its reason, or how it was corrected. */
  words?: string;
  /** The commit it named as holding the correction, when that is not on the line's own branch. */
  correctedIn?: string;
  /** Files it named as showing that. */
  see?: string[];
  /** Other owner rules it named as asking for what the place does. */
  rules?: string[];
  /** The work record that holds a break left for later, and when that record was last looked at. */
  item?: string;
  lookedAt?: string;
}

export interface WrittenReview {
  /** `waiting` for a check, being `checked`, or `done`. */
  state: "waiting" | "checking" | "done";
  /** When the running check claimed it. */
  since?: string;
  attempts: number;
  /** Set once done; `unread` when no attempt gave a decision. */
  verdict?: OwnerRuleWrittenVerdict | "unread";
  reason?: string;
}

interface UpheldWritten {
  kind: WrittenAnswer["kind"];
  /** What the agent had said. */
  words?: string;
  reason: string;
  at: string;
}

/** What became of a break. Every told one that still stands is one of the last eight. */
export type WrittenBreakState =
  | "undelivered"
  | "rule_ended"
  | "gone_before_delivery"
  | "corrected_in_turn"
  | "corrected_later"
  /** Told, and the turn it was told in has not ended. */
  | "delivered"
  /** Told, and the turn's end could not look at its file. */
  | "unseen"
  /** Told, its line still there at the turn's end, and nothing said of it. */
  | "unanswered"
  /** Held by an open work record. */
  | "postponed"
  /** Answered, and the review has not decided. */
  | "disputed"
  /** A review found that it breaks nothing. */
  | "cleared"
  /** A review could not tell, or could not be made. */
  | "undecided"
  /** To be told once more. */
  | "reopened";

function correctedState(item: WrittenBreak, goneAt: string): WrittenBreakState {
  if (item.toldAgainAt !== undefined || item.unseenAt !== undefined) return "corrected_later";
  return item.turnEndedAt === undefined || goneAt <= item.turnEndedAt
    ? "corrected_in_turn"
    : "corrected_later";
}

export function writtenBreakState(item: WrittenBreak): WrittenBreakState {
  if (item.endedAt !== undefined) return "rule_ended";
  if (item.deliveredAt === undefined)
    return item.goneAt === undefined ? "undelivered" : "gone_before_delivery";
  if (item.goneAt !== undefined) return correctedState(item, item.goneAt);
  if (item.tellAgain !== undefined) return "reopened";
  if (item.review !== undefined) {
    if (item.review.state !== "done") return "disputed";
    return item.review.verdict === "no_break" ? "cleared" : "undecided";
  }
  if (item.answer?.kind === "later") return "postponed";
  if (item.turnEndedAt !== undefined) return "unanswered";
  return item.unseenAt === undefined ? "delivered" : "unseen";
}

/**
 * Whether a break's line stands in its file now: `unknown` for a file that could not be read, and
 * `not_looked` where the checkout does not stand on its commit, or it was found after the look.
 * `gone` says that somebody took the line out: a line that is missing because the branch was moved off
 * its commit is `not_looked`.
 */
export type WrittenLinePresence = "present" | "gone" | "unknown" | "not_looked";
