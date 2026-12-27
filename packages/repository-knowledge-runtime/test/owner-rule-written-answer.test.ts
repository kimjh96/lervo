import type { OwnerRuleWrittenAnswerSubject } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  answerWrittenBreak,
  claimWrittenReviews,
  finishWrittenReview,
  postponedItemsDue,
  reopenPostponed,
  waitingWrittenReviews,
  withPostponedUnread,
  type SpokenWrittenAnswer,
} from "../src/owner-rule-written-answer.js";
import { writtenBreakState, type WrittenBreak } from "../src/owner-rule-written-break.js";
import { firstWrittenRecord, type WrittenRecord } from "../src/owner-rule-written-record.js";
import { reviewWrittenAnswer } from "../src/owner-rule-written-review.js";
import { takeWrittenBreaks } from "../src/owner-rule-written-told.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const iso = (minute: number) => at(minute).toISOString();
const EXPIRES = 5 * 60_000;
const readable = { expiresMs: EXPIRES, readable: () => true };

const broken = (id: string, fields: Partial<WrittenBreak> = {}): WrittenBreak => ({
  id,
  ruleId: "rule_a",
  rule: "Name each value.",
  ruleWords: "Name each value.",
  path: "a.ts",
  quote: "wait(500)",
  reason: "It is a literal.",
  commit: "c1",
  branch: "main",
  foundAt: iso(2),
  deliveredAt: iso(3),
  turnEndedAt: iso(4),
  ...fields,
});
const holding = (...breaks: WrittenBreak[]): WrittenRecord => ({
  ...firstWrittenRecord("/w", "base", at(0)),
  breaks,
});
const states = (record: WrittenRecord) => record.breaks.map(writtenBreakState);
const allowed: SpokenWrittenAnswer = {
  kind: "not_a_break",
  words: "E3 allows it",
  see: [],
  rules: [],
};
const fixed: SpokenWrittenAnswer = {
  kind: "corrected",
  words: "named above",
  see: ["b.ts"],
  rules: ["rule_b"],
};
const later: SpokenWrittenAnswer = { kind: "later", item: "pli_1" };
const answered = (answer: SpokenWrittenAnswer = allowed, item = broken("1")) =>
  answerWrittenBreak(holding(item), item.id, answer, at(5));
const claimed = (answer: SpokenWrittenAnswer = allowed) => {
  const { record, claimed: held } = claimWrittenReviews(answered(answer).record, at(6), readable);
  return { record, claim: held[0]! };
};
const look = { presence: () => "present" as const, lines: () => null, ended: () => false };

describe("an agent's answer for a break it was told of (ADR-1020)", () => {
  it("waits for a review, and is held by its record when left for later", () => {
    expect(states(answered().record)).toEqual(["disputed"]);
    expect(answered(fixed).record.breaks[0]!.answer).toEqual({
      kind: "corrected",
      words: "named above",
      see: ["b.ts"],
      rules: ["rule_b"],
      at: iso(5),
    });
    const held = answered(later).record;
    expect(states(held)).toEqual(["postponed"]);
    expect(waitingWrittenReviews(held, at(6), EXPIRES)).toEqual([]);
  });

  it("is refused for a break not known, not told, closed, or already judged the same", () => {
    const result = (item: WrittenBreak, answer: SpokenWrittenAnswer = allowed) =>
      answered(answer, item).result;
    const { deliveredAt: _told, turnEndedAt: _ended, ...untold } = broken("1");
    expect(answerWrittenBreak(holding(), "1", allowed, at(5)).result).toBe("unknown_break");
    expect(result(untold)).toBe("not_told");
    expect(result(broken("1", { goneAt: iso(4) }))).toBe("already_closed");
    expect(result(broken("1", { endedAt: iso(4) }))).toBe("already_closed");
    const upheld = { kind: "not_a_break" as const, reason: "It is one.", at: iso(4) };
    const judged = broken("1", { upheld, tellAgain: "upheld", disputeRefusedAt: iso(4) });
    expect(result(judged)).toBe("already_judged");
    expect(answered(allowed, judged).record.breaks).toEqual([judged]);
    expect([result(judged, fixed), result(judged, later)]).toEqual(["recorded", "recorded"]);
  });
});

describe("the review of an answer (ADR-1020)", () => {
  const yes = { verdict: "break" as const, reason: "It still is one." };
  /** The record once `answer` was given and a review refused it. */
  const refusedOnce = (record: WrittenRecord, answer: SpokenWrittenAnswer) => {
    const given = answerWrittenBreak(record, "1", answer, at(5));
    expect(given.result).toBe("recorded");
    const { record: checking, claimed: held } = claimWrittenReviews(given.record, at(6), readable);
    return finishWrittenReview(checking, held[0]!, yes, at(7));
  };

  it("keeps a refused word that it is no break refused, whatever is refused after it", () => {
    const disputed = refusedOnce(holding(broken("1")), allowed);
    const corrected = refusedOnce(disputed, fixed);
    expect(corrected.breaks[0]!.upheld).toMatchObject({ kind: "corrected" });
    expect(answerWrittenBreak(corrected, "1", allowed, at(8)).result).toBe("already_judged");
  });

  it("still hears why it is no break where only a correction was refused", () => {
    const corrected = refusedOnce(holding(broken("1")), fixed);
    expect(answerWrittenBreak(corrected, "1", allowed, at(8)).result).toBe("recorded");
  });

  it("clears a place that breaks nothing, and tells one that does once more with the reason", () => {
    const { record, claim } = claimed();
    const no = { verdict: "no_break" as const, reason: "E3 allows it." };
    const cleared = finishWrittenReview(record, claim, no, at(7));
    expect(states(cleared)).toEqual(["cleared"]);
    const yes = { verdict: "break" as const, reason: "E3 is on tests." };
    const upheld = finishWrittenReview(record, claim, yes, at(7));
    expect(states(upheld)).toEqual(["reopened"]);
    expect(upheld.breaks[0]!.upheld).toMatchObject({
      kind: "not_a_break",
      words: "E3 allows it",
      reason: "E3 is on tests.",
    });
    const again = takeWrittenBreaks(upheld, look, at(8));
    expect(again.taken).toHaveLength(1);
    expect(again.record.breaks[0]).toMatchObject({ deliveredAt: iso(3), toldAgainAt: iso(8) });
    expect(states(again.record)).toEqual(["delivered"]);
  });

  it("counts a place found corrected as corrected when that was said, and not as standing", () => {
    const { record, claim } = claimed(fixed);
    const no = { verdict: "no_break" as const, reason: "The value is named." };
    const done = finishWrittenReview(record, claim, no, at(9));
    expect([states(done), done.breaks[0]!.goneAt]).toEqual([["corrected_later"], iso(5)]);
    const gone = finishWrittenReview(record, claim, "line_gone", at(9));
    expect([states(gone), gone.breaks[0]!.goneAt]).toEqual([["corrected_later"], iso(5)]);
  });

  it("says it is undecided when it cannot tell, or failed twice, and never clears it", () => {
    const { record, claim } = claimed();
    const unsure = { verdict: "cannot_tell" as const, reason: "A file was not given." };
    expect(states(finishWrittenReview(record, claim, unsure, at(7)))).toEqual(["undecided"]);
    const failed = finishWrittenReview(record, claim, null, at(7));
    expect(states(failed)).toEqual(["disputed"]);
    const second = claimWrittenReviews(failed, at(8), readable);
    const twice = finishWrittenReview(second.record, second.claimed[0]!, null, at(9));
    expect(states(twice)).toEqual(["undecided"]);
    expect(twice.breaks[0]!.review).toMatchObject({ verdict: "unread", attempts: 2 });
  });

  it("claims four at once, leaves one it cannot read waiting, and takes over an expired claim", () => {
    const review = { state: "waiting" as const, attempts: 0 };
    const answer = { kind: "changed" as const, at: iso(5) };
    const many = holding(
      ...["1", "2", "3", "4", "5", "6"].map((id) => broken(id, { answer, review })),
    );
    const some = { ...readable, readable: ({ id }: WrittenBreak) => id !== "1" };
    const first = claimWrittenReviews(many, at(6), some);
    expect(first.claimed.map(({ id }) => id)).toEqual(["2", "3", "4", "5"]);
    expect(first.record.breaks[0]!.review).toEqual(review);
    expect(waitingWrittenReviews(first.record, at(7), EXPIRES).map(({ id }) => id)).toEqual([
      "1",
      "6",
    ]);
    const late = claimWrittenReviews(first.record, at(11), some);
    expect(late.claimed.map(({ id }) => id)).toEqual(["2", "3", "4", "5"]);
    // The first check's late decision is not taken for the second's claim.
    const no = { verdict: "no_break" as const, reason: "Fine." };
    expect(finishWrittenReview(late.record, first.claimed[0]!, no, at(12))).toBe(late.record);
    const last = claimWrittenReviews(late.record, at(17), some).record;
    expect(states(last).slice(1, 5)).toEqual(Array(4).fill("undecided"));
  });

  it("records nothing for an answer given anew while it ran, and ends with an ended rule", () => {
    const { record, claim } = claimed();
    const anew = answerWrittenBreak(record, "1", later, at(7)).record;
    const no = { verdict: "no_break" as const, reason: "Fine." };
    expect(finishWrittenReview(anew, claim, no, at(8))).toBe(anew);
    expect(states(finishWrittenReview(record, claim, "rule_ended", at(8)))).toEqual(["rule_ended"]);
  });
});

describe("a break left for later (ADR-1020)", () => {
  it("is told once more when its record is not open, and looked at every half hour until then", () => {
    const held = answered(later).record;
    expect(postponedItemsDue(held, at(34))).toEqual([]);
    expect(postponedItemsDue(held, at(35))).toEqual(["pli_1"]);
    const open = reopenPostponed(held, { items: ["pli_1"], open: new Set(["pli_1"]) }, at(35));
    expect(states(open)).toEqual(["postponed"]);
    expect(postponedItemsDue(open, at(36))).toEqual([]);
    const closed = reopenPostponed(held, { items: ["pli_1"], open: new Set() }, at(35));
    expect(states(closed)).toEqual(["reopened"]);
    expect(closed.breaks[0]).not.toHaveProperty("answer");
  });

  it("says since when its work record could not be read, until it was read", () => {
    const held = answered(later).record;
    const unread = withPostponedUnread(held, at(35));
    expect(unread.postponedUnreadSince).toBe(at(35).toISOString());
    expect(withPostponedUnread(unread, at(36))).toBe(unread);
    expect(states(unread)).toEqual(["postponed"]);
    expect(postponedItemsDue(unread, at(36))).toEqual(["pli_1"]);
    const read = reopenPostponed(unread, { items: ["pli_1"], open: new Set(["pli_1"]) }, at(37));
    expect(read).not.toHaveProperty("postponedUnreadSince");
  });
});

describe("the call that decides an answer (ADR-1020)", () => {
  const subject: OwnerRuleWrittenAnswerSubject = {
    rule: "Name each value.",
    documents: [{ path: "d.md", text: "A test reads the\nmodule it tests.", cut: false }],
    otherRules: [{ ruleId: "rule_b", text: "Show a fixed code." }],
    place: { path: "a.ts", quote: "wait(500)", ruleWords: "Name", reason: "A literal." },
    file: { path: "a.ts", text: "wait(500);", cut: false },
    shown: [{ path: "b.ts", text: "wait(900) stands here too", cut: false }],
    notRead: [],
    answer: { kind: "not_a_break", words: "allowed" },
  };
  const decide = (value: unknown) =>
    reviewWrittenAnswer(subject, async () => ({ status: "answered", value }) as never);
  const answer = (words: string, verdict = "no_break") => ({
    schemaVersion: 1,
    verdict,
    reason: "So.",
    words,
  });

  it("rests on exact words of the rule, its document, or a rule named, or decides nothing", async () => {
    expect(await decide(answer("A test reads the module"))).toMatchObject({ verdict: "no_break" });
    expect(await decide(answer("Show a fixed code."))).toMatchObject({ verdict: "no_break" });
    expect(await decide(answer("Name each value.", "break"))).toMatchObject({ verdict: "break" });
    // The agent's own words, the file, and the files the agent named are no ground for a decision.
    for (const words of ["allowed", "wait(500)", "wait(900) stands here too", ""])
      expect(await decide(answer(words)), words).toMatchObject({ verdict: "cannot_tell" });
  });

  it("is no decision when it failed or left its contract", async () => {
    expect(await decide({ verdict: "no_break" })).toBeNull();
    const failed = async () => ({ status: "failed" }) as never;
    expect(await reviewWrittenAnswer(subject, failed)).toBeNull();
  });
});
