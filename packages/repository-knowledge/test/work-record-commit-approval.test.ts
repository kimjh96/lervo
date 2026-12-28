import { describe, expect, it } from "vitest";

import { commitApproval } from "../src/work-record-commit-approval.js";
import { foldWorkLedger, type WorkAgent } from "../src/work-record.js";
import { agent, at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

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

/** Orin's scenes on 8f0908a84 (pli_4a0cab8a): the commit's work is known by more than a review. */
describe("who made the commit, and the work that brought it", () => {
  const pushed = (room: Room, itemId: string) => {
    const payload = { itemId, commit: head, ref: "refs/heads/x", landedRevision: null };
    const event = { type: "plan.work.pushed" as const, payload: { ...payload, occurredAt: at } };
    room.ledger = foldWorkLedger([event], room.ledger);
  };

  it("counts no approval its maker said on a record it gave itself", () => {
    const { room, work, records } = setting();
    const mine = room.given(juno, juno, work);
    expect(room.done(juno, mine, head, "approve").ok).toBe(true);
    // Nothing says yet who made the commit, and nobody asked Juno to judge it.
    expect(commitApproval(room.ledger, head).makers).toBeNull();
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });
    pushed(room, work);
    expect(commitApproval(room.ledger, head).makers).toEqual([juno.agentId]);
    expect(records().approved).toBe(false);
  });

  it("counts such a record's approval once the records say another agent made the commit", () => {
    const { room, work, records } = setting();
    const own = room.given(orin, orin, null);
    expect(room.done(orin, own, head, "approve").ok).toBe(true);
    expect(records().approved).toBe(false);
    expect(room.done(juno, work, head).ok).toBe(true);
    expect(records()).toEqual({ approved: true, approvals: [own], problems: [] });
  });

  it("counts no approval of the work itself by its worker, once a push or a review shows whose it is", () => {
    const { room, work, records } = setting();
    expect(room.done(juno, work, head, "approve").ok).toBe(true);
    // The record alone reads as one that asked Juno to judge the commit, so the answer says so.
    expect(commitApproval(room.ledger, head)).toMatchObject({ approved: true, makers: null });
    pushed(room, work);
    expect(records()).toEqual({ approved: false, approvals: [], problems: [] });

    const reviewed = setting();
    reviewed.judge(bora, other, "approve");
    expect(reviewed.room.done(juno, reviewed.work, head, "approve").ok).toBe(true);
    expect(reviewed.records().approved).toBe(false);
  });

  it("sees a problem on the work whose result names the commit, approved on a plain record", () => {
    const { room, work, judge, records } = setting();
    const problem = judge(bora, other, "problem");
    const asked = room.given(yuna, orin, null);
    expect(room.done(orin, asked, head, "approve").ok).toBe(true);
    // Until a record names the commit's work, the answer says that it knows none.
    expect(commitApproval(room.ledger, head)).toMatchObject({ approved: true, works: [] });
    expect(room.done(juno, work, head).ok).toBe(true);
    expect(commitApproval(room.ledger, head).works).toEqual([work]);
    expect(records()).toEqual({ approved: false, approvals: [asked], problems: [problem] });
  });

  it("takes a push for who made it, not for the work, since its turn may be another work's", () => {
    const { room, root, judge, records } = setting();
    const unrelated = room.given(yuna, juno, root);
    const review = room.review(juno, bora, unrelated, unrelated);
    expect(room.done(bora, review, other, "problem").ok).toBe(true);
    pushed(room, unrelated);
    judge(orin, head, "approve");
    expect(records()).toMatchObject({ approved: true, problems: [] });
  });

  /** Bora counts as a maker in each scene, and found a problem in the commit; Orin approved it. */
  it.each<[string, (scene: ReturnType<typeof setting>) => string]>([
    [
      "noted the commit on a result without a verdict",
      ({ room, root, judge }) => {
        expect(room.done(bora, room.given(yuna, bora, root), head).ok).toBe(true);
        return judge(bora, head, "problem");
      },
    ],
    [
      "pushed the commit in its review's turn",
      ({ room, work }) => {
        const review = room.review(juno, bora, work, work);
        pushed(room, review);
        expect(room.done(bora, review, head, "problem").ok).toBe(true);
        return review;
      },
    ],
    [
      "judged it on a plain record that was itself reviewed",
      ({ room, root }) => {
        const asked = room.given(yuna, bora, root);
        const review = room.review(bora, haru, asked, asked);
        expect(room.done(haru, review, null, "approve").ok).toBe(true);
        expect(room.done(bora, asked, head, "problem").ok).toBe(true);
        return asked;
      },
    ],
  ])("keeps the problem of a reviewer that %s", (_, scene) => {
    const all = setting();
    const problem = scene(all);
    const approval = all.judge(orin, head, "approve");
    expect(commitApproval(all.room.ledger, head).makers).toContain(bora.agentId);
    expect(all.records()).toEqual({ approved: false, approvals: [approval], problems: [problem] });
  });
});
