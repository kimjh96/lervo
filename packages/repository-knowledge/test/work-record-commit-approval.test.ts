import { describe, expect, it } from "vitest";

import { commitApproval } from "../src/work-record-commit-approval.js";
import type { WorkAgent } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_ecc4bea1: #2717 asked to land with a work record's ID, and its last commit had no approval.
 */
const head = "2".repeat(40);
const other = "6".repeat(40);
const bora = agent("bora");

type Verdict = "approve" | "problem";

/** Juno's work, whose reviews judge commits. */
function setting() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  const judge = (by: WorkAgent, commit: string | null, verdict: Verdict, on = work) => {
    const review = room.review(on === work ? juno : haru, by, on, on);
    expect(room.done(by, review, commit, verdict).ok).toBe(true);
    return review;
  };
  const records = (commit = head) => {
    const { approved, approvals, problems } = commitApproval(room.ledger, commit);
    const ids = (verdicts: typeof approvals) => verdicts.map(({ itemId }) => itemId);
    return { approved, approvals: ids(approvals), problems: ids(problems) };
  };
  return { room, root, work, judge, records };
}

describe("whether a commit is approved (pli_ecc4bea1)", () => {
  it("is not when no verdict names it, also when another commit of the work is approved", () => {
    const { judge, records } = setting();
    judge(orin, other, "approve");
    judge(bora, null, "approve");
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });
  });

  it("is once a reviewer approved it, and names every record that says so, oldest first", () => {
    const { room, root, judge, records } = setting();
    const first = judge(orin, head, "approve");
    const bundle = room.given(yuna, haru, root);
    const second = judge(orin, head, "approve", bundle);
    const third = judge(bora, head, "approve");
    expect(records()).toEqual({ approved: true, approvals: [first, second, third], problems: [] });
    expect(commitApproval(room.ledger, head).approvals[0]).toMatchObject({
      by: orin,
      commit: head,
    });
  });

  it("is when the approval was said on a record that reviews no work", () => {
    const { room, records } = setting();
    const asked = room.given(yuna, orin, null);
    expect(room.done(orin, asked, head, "approve").ok).toBe(true);
    expect(records()).toEqual({ approved: true, approvals: [asked], problems: [] });
  });

  it.each([
    ["the commit", head],
    ["a later commit of the work", other],
    ["the work, naming no commit", null],
  ])("is not once its reviewer finds a problem in %s", (_, commit) => {
    const { judge, records } = setting();
    judge(orin, head, "approve");
    const problem = judge(orin, commit, "problem");
    expect(records()).toEqual({ approved: false, approvals: [], problems: [problem] });
  });

  it("is not while another reviewer's problem on the work is unanswered", () => {
    const { judge, records } = setting();
    const problem = judge(bora, other, "problem");
    const approval = judge(orin, head, "approve");
    expect(records()).toEqual({ approved: false, approvals: [approval], problems: [problem] });
    judge(bora, head, "approve");
    expect(records().approved).toBe(true);
  });

  it("keeps a problem in the commit itself after its reviewer approved a fix of it", () => {
    const { judge, records } = setting();
    judge(orin, head, "approve");
    const problem = judge(bora, head, "problem");
    judge(bora, other, "approve");
    expect(records().problems).toEqual([problem]);
    expect(records().approved).toBe(false);
  });

  it("is when the other reviewer's last word on the work is an approval of another commit", () => {
    const { judge, records } = setting();
    judge(bora, "8".repeat(40), "problem");
    judge(bora, other, "approve");
    judge(orin, head, "approve");
    expect(records().approved).toBe(true);
  });

  it("is not by the worker's own word, and its own problem holds nothing", () => {
    const { room, work, judge, records } = setting();
    judge(orin, head, "approve");
    room.hand(juno, work, orin);
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });
    const own = setting();
    own.judge(orin, other, "problem");
    own.judge(bora, head, "approve");
    own.room.hand(juno, own.work, orin);
    expect(own.records().approved).toBe(true);
  });

  it("lets another reviewer's approval answer the problem of one that is gone", () => {
    const { room, judge, records } = setting();
    const problem = judge(bora, other, "problem");
    room.gone(bora, yuna);
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });
    expect(records(other).problems).toEqual([problem]);
    judge(orin, head, "approve");
    expect(records().approved).toBe(true);
  });

  it("is not by an approval on a review that was dropped", () => {
    const { room, judge, records } = setting();
    expect(room.drop(juno, judge(orin, head, "approve")).ok).toBe(true);
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });
  });

  it("is while another review of the work is still open, since that names no commit", () => {
    const { room, work, judge, records } = setting();
    judge(orin, head, "approve");
    room.review(juno, bora, work, work);
    expect(records().approved).toBe(true);
  });
});
