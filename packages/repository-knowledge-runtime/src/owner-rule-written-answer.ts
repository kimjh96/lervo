// ADR-1020: what an agent answers for a break it was told of, and what the review makes of it. The
// agent's word closes nothing: a review that did not write the text decides, and one that finds a
// break has it told once more. A break left for later is held by an open work record alone.
import type { OwnerRuleWrittenAnswerKind } from "@lervo/repository-knowledge";

import {
  writtenBreakState,
  type WrittenAnswer,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenReview,
} from "./owner-rule-written-break.js";
import type { WrittenRecord } from "./owner-rule-written-record.js";
import type { WrittenReviewDecision } from "./owner-rule-written-review.js";

/** The most answers one check reviews; a later one reviews the rest. */
const REVIEWS_PER_CLAIM = 4;
/** How often a review is tried; an answer still not decided then is undecided. */
const MAXIMUM_ATTEMPTS = 2;
/** How often the record that holds a postponed break is looked at. */
const POSTPONED_LOOK_MS = 30 * 60_000;

/** An agent's own answer. */
export type SpokenWrittenAnswer =
  | { kind: "not_a_break"; words: string; see: string[]; rules: string[] }
  | {
      kind: "corrected";
      words: string;
      see: string[];
      rules: string[];
      /** The commit that holds the correction, when that is not on the line's own branch. */
      correctedIn?: string;
    }
  | { kind: "later"; item: string };

export type WrittenAnswerResult =
  | "recorded"
  | "unknown_break"
  /** No call was denied for it yet, so there is nothing to answer. */
  | "not_told"
  /** Its line is gone, its rule ended, or a review cleared it. */
  | "already_closed"
  /** A review already refused the word that it is no break. */
  | "already_judged";

const CLOSED: readonly WrittenBreakState[] = [
  "rule_ended",
  "corrected_in_turn",
  "corrected_later",
  "cleared",
];
const UNTOLD: readonly WrittenBreakState[] = ["undelivered", "gone_before_delivery"];

function refused(item: WrittenBreak, answer: SpokenWrittenAnswer): WrittenAnswerResult | null {
  const state = writtenBreakState(item);
  if (UNTOLD.includes(state)) return "not_told";
  if (CLOSED.includes(state)) return "already_closed";
  return answer.kind === "not_a_break" && item.disputeRefusedAt !== undefined
    ? "already_judged"
    : null;
}

/** The record with `change` in the place of one break. */
const withBreak = (
  record: WrittenRecord,
  item: WrittenBreak,
  change: WrittenBreak,
  at: string,
) => ({
  ...record,
  breaks: record.breaks.map((each) => (each === item ? change : each)),
  updatedAt: at,
});

/** Records the agent's answer; one given again replaces the last. */
export function answerWrittenBreak(
  record: WrittenRecord,
  id: string,
  answer: SpokenWrittenAnswer,
  now: Date,
): { record: WrittenRecord; result: WrittenAnswerResult } {
  const item = record.breaks.find((each) => each.id === id);
  const result = item === undefined ? "unknown_break" : refused(item, answer);
  if (item === undefined || result !== null) return { record, result: result ?? "unknown_break" };
  const at = now.toISOString();
  const { tellAgain: _again, review: _review, ...rest } = item;
  const answered: WrittenBreak =
    answer.kind === "later"
      ? { ...rest, answer: { kind: "later", item: answer.item, at } }
      : {
          ...rest,
          answer: {
            kind: answer.kind,
            words: answer.words,
            at,
            ...(answer.kind === "not_a_break" || answer.correctedIn === undefined
              ? {}
              : { correctedIn: answer.correctedIn }),
            ...(answer.see.length === 0 ? {} : { see: [...answer.see] }),
            ...(answer.rules.length === 0 ? {} : { rules: [...answer.rules] }),
          },
          review: { state: "waiting", attempts: 0 },
        };
  return { record: withBreak(record, item, answered, at), result: "recorded" };
}

/** A break with the answer a review decides. */
export interface ClaimedWrittenAnswer extends WrittenBreak {
  answer: WrittenAnswer & { kind: OwnerRuleWrittenAnswerKind };
  review: WrittenReview;
}

const expired = ({ state, since }: WrittenReview, now: Date, expiresMs: number) =>
  state === "checking" && now.getTime() - Date.parse(since ?? "") >= expiresMs;

const waits = (item: WrittenBreak, now: Date, expiresMs: number) =>
  item.review !== undefined &&
  writtenBreakState(item) === "disputed" &&
  (item.review.state === "waiting" || expired(item.review, now, expiresMs));

/** The breaks whose answer a check would claim or close now. */
export function waitingWrittenReviews(
  record: WrittenRecord,
  now: Date,
  expiresMs: number,
): WrittenBreak[] {
  return record.breaks.filter((item) => waits(item, now, expiresMs));
}

/**
 * Claims the oldest answers that wait and whose place is `readable` now; the others wait for a check
 * that can read it. One whose last claim expired is done, and not read.
 */
export function claimWrittenReviews(
  record: WrittenRecord,
  now: Date,
  { expiresMs, readable }: { expiresMs: number; readable: (item: WrittenBreak) => boolean },
): { record: WrittenRecord; claimed: ClaimedWrittenAnswer[] } {
  const at = now.toISOString();
  const claimed: ClaimedWrittenAnswer[] = [];
  const breaks = record.breaks.map((item): WrittenBreak => {
    const { answer, review } = item;
    if (!waits(item, now, expiresMs) || review === undefined || answer === undefined) return item;
    const { kind } = answer;
    if (kind === "later") return item;
    const { attempts } = review;
    if (attempts >= MAXIMUM_ATTEMPTS)
      return { ...item, review: { state: "done", attempts, verdict: "unread" } };
    if (claimed.length === REVIEWS_PER_CLAIM || !readable(item)) return item;
    const next = {
      ...item,
      answer: { ...answer, kind },
      review: { state: "checking" as const, since: at, attempts: attempts + 1 },
    };
    claimed.push(next);
    return next;
  });
  return { record: { ...record, breaks, updatedAt: at }, claimed };
}

/** The break once its review decided. */
function decided(
  item: ClaimedWrittenAnswer,
  { verdict, reason }: WrittenReviewDecision,
  at: string,
): WrittenBreak {
  const { answer, review, ...rest } = item;
  if (verdict === "break")
    return {
      ...rest,
      tellAgain: "upheld",
      upheld: {
        kind: answer.kind,
        reason,
        at,
        ...(answer.words === undefined ? {} : { words: answer.words }),
      },
      ...(answer.kind === "not_a_break" ? { disputeRefusedAt: at } : {}),
    };
  // The review decides whether the place was corrected; when it was is when that was said.
  if (verdict === "no_break" && answer.kind !== "not_a_break")
    return { ...rest, answer, goneAt: answer.at };
  return {
    ...rest,
    answer,
    review: { state: "done", attempts: review.attempts, verdict, reason },
  };
}

/**
 * Records one claimed review: null when nothing could be decided, `rule_ended` when the owner had
 * ended the rule, `line_gone` when the line has left its file. Nothing is recorded when the claim is
 * no longer the one reviewed; a new answer ends the claim.
 */
export function finishWrittenReview(
  record: WrittenRecord,
  claim: ClaimedWrittenAnswer,
  decision: WrittenReviewDecision | "rule_ended" | "line_gone" | null,
  now: Date,
): WrittenRecord {
  const held = record.breaks.find(({ id }) => id === claim.id);
  if (
    held?.review?.state !== "checking" ||
    held.review.since !== claim.review.since ||
    writtenBreakState(held) !== "disputed"
  )
    return record;
  const at = now.toISOString();
  const { attempts } = held.review;
  let next: WrittenBreak;
  if (decision === "rule_ended") next = { ...held, endedAt: at };
  else if (decision === "line_gone") {
    const { review: _review, ...rest } = held;
    next = { ...rest, goneAt: claim.answer.kind === "not_a_break" ? at : claim.answer.at };
  } else if (decision !== null)
    next = decided({ ...held, answer: claim.answer, review: held.review }, decision, at);
  else
    next = {
      ...held,
      review:
        attempts < MAXIMUM_ATTEMPTS
          ? { state: "waiting", attempts }
          : { state: "done", attempts, verdict: "unread" },
    };
  return withBreak(record, held, next, at);
}

/** The work records that hold a postponed break and are due to be looked at. */
export function postponedItemsDue(record: WrittenRecord, now: Date): string[] {
  const due = record.breaks.flatMap((item) => {
    const { answer } = item;
    if (writtenBreakState(item) !== "postponed" || answer?.item === undefined) return [];
    const since = now.getTime() - Date.parse(answer.lookedAt ?? answer.at);
    return since >= POSTPONED_LOOK_MS ? [answer.item] : [];
  });
  return [...new Set(due)];
}

/** The record when the work records of postponed breaks could not be read: it says since when. */
export function withPostponedUnread(record: WrittenRecord, now: Date): WrittenRecord {
  if (record.postponedUnreadSince !== undefined) return record;
  const at = now.toISOString();
  return { ...record, postponedUnreadSince: at, updatedAt: at };
}

/**
 * The record once the work records in `items` were read: a break whose record is not among the
 * `open` ones is told once more. One that could not be read stays due, so a look with nothing due
 * ends what `withPostponedUnread` said too.
 */
export function reopenPostponed(
  record: WrittenRecord,
  looked: { items: readonly string[]; open: ReadonlySet<string> },
  now: Date,
): WrittenRecord {
  const at = now.toISOString();
  const breaks = record.breaks.map((item): WrittenBreak => {
    const { answer, ...rest } = item;
    if (writtenBreakState(item) !== "postponed" || answer?.item === undefined) return item;
    if (!looked.items.includes(answer.item)) return item;
    return looked.open.has(answer.item)
      ? { ...item, answer: { ...answer, lookedAt: at } }
      : { ...rest, tellAgain: "record_closed" };
  });
  const { postponedUnreadSince: _unread, ...read } = record;
  return { ...read, breaks, updatedAt: at };
}
