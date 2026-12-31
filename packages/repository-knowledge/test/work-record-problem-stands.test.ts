import { describe, expect, it } from "vitest";

import {
  approvedSinceKey,
  NO_PROBLEM_ANSWERS,
  type ProblemAnswers,
  problemQuestions,
  problemStands,
  unapprovedWords,
} from "../src/work-record-approval.js";
import type { WorkAgent } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const [OLD, FOUND, FIX] = ["a", "f", "b"].map((digit) => digit.repeat(40)) as [
  string,
  string,
  string,
];
const bora = agent("bora");

/**
 * pli_d1b5974c: a list named problems a later review had already approved as if they still stood,
 * since a parent its reviews call answers nothing itself. Orin finds a problem in Juno's work.
 */
function problemGiven() {
  const room = new Room();
  const root = room.owner(yuna);
  const parent = room.given(yuna, juno, root);
  const work = room.given(juno, juno, parent);
  const review = room.review(juno, orin, parent, work);
  expect(room.done(orin, review, null, "problem").ok).toBe(true);
  const at = room.record(review).verdicts[0]!.at;
  const stands = (itemId: string, by: WorkAgent = orin, when: string | null = at) =>
    problemStands(
      room.ledger,
      room.record(itemId),
      { agentId: by.agentId, at: when },
      NO_PROBLEM_ANSWERS,
    );
  return { room, parent, work, review, at, stands };
}

describe("whether a problem still stands (pli_d1b5974c)", () => {
  it("ends on every record it called once its reviewer approves the work in a later review", () => {
    const { room, parent, work, review, stands } = problemGiven();
    expect([parent, review].map((itemId) => stands(itemId))).toEqual([true, true]);
    const again = room.review(juno, orin, parent, work);
    // A review that only opened answers nothing.
    expect(stands(parent)).toBe(true);
    expect(room.done(orin, again, FIX, "approve").ok).toBe(true);
    expect([parent, work, review].map((itemId) => stands(itemId))).toEqual([false, false, false]);
    // The same for one whose reason was lost, so its time is not known.
    expect(stands(parent, orin, null)).toBe(false);
  });

  it("stays when only another reviewer approves the work", () => {
    const { room, parent, work, stands } = problemGiven();
    expect(room.done(bora, room.review(juno, bora, parent, work), FIX, "approve").ok).toBe(true);
    expect(stands(parent)).toBe(true);
  });

  it("stays while its reviewer approves other work under the same record", () => {
    const { room, parent, stands } = problemGiven();
    const other = room.given(juno, juno, parent);
    expect(room.done(orin, room.review(juno, orin, parent, other), FIX, "approve").ok).toBe(true);
    expect([stands(parent), stands(parent, orin, null)]).toEqual([true, true]);
  });

  it("stays when the approval came before it, and ends only the problem before an approval", () => {
    const { room, parent, work, stands } = problemGiven();
    expect(room.done(orin, room.review(juno, orin, parent, work), FIX, "approve").ok).toBe(true);
    const last = room.review(juno, orin, parent, work);
    expect(room.done(orin, last, null, "problem").ok).toBe(true);
    const later = room.record(last).verdicts[0]!.at;
    expect([stands(parent), stands(parent, orin, later)]).toEqual([false, true]);
    expect(stands(parent, orin, null)).toBe(true);
  });

  it("stays when the approving review was dropped, as its approval counts for nothing", () => {
    const { room, parent, work, stands } = problemGiven();
    const again = room.review(juno, orin, parent, work);
    expect(room.done(orin, again, FIX, "approve").ok).toBe(true);
    expect(room.drop(juno, again).ok).toBe(true);
    expect(stands(parent)).toBe(true);
  });

  it("stays when the review it was said in is not found", () => {
    const { parent, stands } = problemGiven();
    expect(stands(parent, bora, null)).toBe(true);
    expect(stands(parent, orin, "2020-01-01T00:00:00.000Z")).toBe(true);
  });

  // The earlier record it waited for is the review, so only `after` leads from the record to it.
  it("ends on a record that waited for the review, once its reviewer approves the work", () => {
    const { room, work, review, at, parent } = problemGiven();
    const waited = room.assign(juno, juno, null, "later", [review]);
    const later = waited.ok ? waited.itemId! : "";
    const elsewhere = room.record(later);
    const stands = () =>
      problemStands(room.ledger, elsewhere, { agentId: orin.agentId, at }, NO_PROBLEM_ANSWERS);
    expect([elsewhere.after, stands()]).toEqual([[review], true]);
    expect(room.done(orin, room.review(juno, orin, parent, work), FIX, "approve").ok).toBe(true);
    expect(stands()).toBe(false);
  });
});

/** Two reviews of one work are open: Orin finds a problem on `found`, then the other approves. */
function twoReviewsOpen(found: string | null, approved: string | null, result?: string) {
  const room = new Room();
  const parent = room.given(yuna, juno, room.owner(yuna));
  const work = room.given(juno, haru, parent);
  const [older, newer] = [
    room.review(juno, orin, parent, work),
    room.review(juno, orin, parent, work),
  ];
  if (result !== undefined) expect(room.done(haru, work, result).ok).toBe(true);
  expect(room.done(orin, newer, found, "problem").ok).toBe(true);
  const at = room.record(newer).verdicts[0]!.at;
  expect(room.done(orin, older, approved, "approve").ok).toBe(true);
  const each = [parent, work, newer].map((itemId) => room.record(itemId));
  const stands = (answers: ProblemAnswers, when: string | null = at) =>
    each.map((record) =>
      problemStands(room.ledger, record, { agentId: orin.agentId, at: when }, answers),
    );
  const questions = each.map((record) =>
    problemQuestions(room.ledger, record, { agentId: orin.agentId, at }),
  );
  return { room, work, stands, questions };
}

describe("which approval answers a problem (Nari, pli_d1b5974c)", () => {
  const none = [false, false, false];
  const all = [true, true, true];

  it("keeps a problem on newer work when an older review still open approves an older commit", () => {
    const { room, work, stands, questions } = twoReviewsOpen(FOUND, OLD);
    expect([stands(NO_PROBLEM_ANSWERS), stands(NO_PROBLEM_ANSWERS, null)]).toEqual([all, all]);
    // The gate holds the work for the same reason, so its worker reads why.
    const held = unapprovedWords(room.ledger, room.record(work), FOUND);
    expect(held.map(({ holds, commit }) => [holds, commit])).toEqual([["other", OLD]]);
    const asked = [{ problem: FOUND, approved: [OLD], result: null }];
    expect(questions).toEqual([asked, asked, asked]);
  });

  it("keeps it when the work's result is the commit the problem was found on", () => {
    const { stands, questions } = twoReviewsOpen(FOUND, OLD, FOUND);
    expect(stands(NO_PROBLEM_ANSWERS)).toEqual(all);
    expect(questions[0]).toEqual([{ problem: FOUND, approved: [OLD], result: FOUND }]);
  });

  it("ends it when Git says the approved commit is newer, for that problem's commit only", () => {
    const { stands } = twoReviewsOpen(FOUND, FIX);
    const newer = (problem: string) => ({
      ...NO_PROBLEM_ANSWERS,
      newer: new Set([approvedSinceKey(problem, FIX)]),
    });
    expect([stands(newer(FOUND)), stands(newer(OLD))]).toEqual([none, all]);
  });

  it("ends it when the approval closes the work's result, as the gate counts it", () => {
    expect(twoReviewsOpen(FOUND, OLD, OLD).stands(NO_PROBLEM_ANSWERS)).toEqual(none);
    const merged = twoReviewsOpen(FOUND, OLD, FIX);
    const landed = { covering: new Map([[FIX, [OLD]]]), before: new Map() };
    expect(
      unapprovedWords(merged.room.ledger, merged.room.record(merged.work), FIX, landed),
    ).toEqual([]);
    expect(merged.stands({ ...NO_PROBLEM_ANSWERS, landed })).toEqual(none);
    expect(merged.stands(NO_PROBLEM_ANSWERS)).toEqual(all);
  });

  it.each([
    ["the approval names no commit", FOUND, null],
    ["the problem named no commit", null, FIX],
    ["both name one commit", FOUND, FOUND],
  ])("ends it without asking Git when %s", (_, found, approved) => {
    const { stands, questions } = twoReviewsOpen(found, approved);
    expect([stands(NO_PROBLEM_ANSWERS), questions]).toEqual([none, [[], [], []]]);
  });

  it("asks of every later approval, the latest first, and of none before the problem", () => {
    const room = new Room();
    const parent = room.given(yuna, juno, room.owner(yuna));
    const work = room.given(juno, juno, parent);
    const verdict = (commit: string, said: "approve" | "problem") =>
      expect(room.done(orin, room.review(juno, orin, parent, work), commit, said).ok).toBe(true);
    verdict("c".repeat(40), "approve");
    verdict(FOUND, "problem");
    verdict(OLD, "approve");
    verdict(FIX, "approve");
    const problem = { agentId: orin.agentId, at: null };
    expect(problemQuestions(room.ledger, room.record(parent), problem)).toEqual([
      { problem: FOUND, approved: [FIX, OLD], result: null },
    ]);
  });
});
