// ADR-0777: a pull request merges only once every review of the work it carries approves its head.
import { describe, expect, it } from "vitest";

import { unapprovedHead } from "../src/work-record-merge-approval.js";
import { haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const [X, Y, Z, W] = ["a", "b", "c", "d"].map((letter) => letter.repeat(40)) as [
  string,
  string,
  string,
  string,
];

/** Haru gives `commit` and Orin reviews it, as Yuna asks. */
function reviewed(commit: string) {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, haru, root);
  room.end(yuna, root);
  room.done(haru, work, commit);
  room.end(haru, work, { changedFiles: true });
  const review = room.review(yuna, orin, root, work);
  room.end(yuna, root);
  return { room, root, work, review };
}

describe("a merge of a pull request whose work has reviews (ADR-0777)", () => {
  it("is held by an approval given before a later commit, naming the review", () => {
    // #1465: Bora approved 655957752, then a merge of the base became the head 2427e04ac.
    const { room, work, review } = reviewed(X);
    room.done(orin, review, X, "approve");
    expect(unapprovedHead(room.ledger, new Set([X, Y]), Y)).toEqual([
      {
        itemId: work,
        reviews: [review],
        holding: [{ itemId: review, by: orin, holds: "other", commit: X, with: null }],
      },
    ]);
  });

  it("runs once the reviewer approves the head again", () => {
    const { room, root, work, review } = reviewed(X);
    room.done(orin, review, X, "approve");
    room.end(orin, review);
    const again = room.review(yuna, orin, root, work);
    room.done(orin, again, Y, "approve");
    expect(unapprovedHead(room.ledger, new Set([X, Y]), Y)).toEqual([]);
  });

  it("is held by a review that has no verdict yet", () => {
    const { room, work, review } = reviewed(X);
    expect(unapprovedHead(room.ledger, new Set([X]), X)).toEqual([
      {
        itemId: work,
        reviews: [review],
        holding: [{ itemId: review, by: orin, holds: "open", commit: null, with: null }],
      },
    ]);
  });

  it("is held by every reviewer whose last word is not the head's approval", () => {
    const { room, root, work, review } = reviewed(X);
    const second = room.review(yuna, juno, root, work);
    room.done(orin, review, Y, "approve");
    room.done(juno, second, X, "approve");
    expect(unapprovedHead(room.ledger, new Set([X, Y]), Y)).toEqual([
      {
        itemId: work,
        reviews: [second],
        holding: [{ itemId: second, by: juno, holds: "other", commit: X, with: null }],
      },
    ]);
  });

  it("takes a verdict naming no commit only for the result that is the head", () => {
    const { room, work, review } = reviewed(Y);
    room.done(orin, review, null, "approve");
    expect(unapprovedHead(room.ledger, new Set([X, Y]), Y)).toEqual([]);
    expect(unapprovedHead(room.ledger, new Set([X, Y, Z]), Z)).toEqual([
      {
        itemId: work,
        reviews: [review],
        holding: [{ itemId: review, by: orin, holds: "other", commit: null, with: null }],
      },
    ]);
  });

  it("finds the work by the commit it was sent back with", () => {
    const { room, root, work, review } = reviewed(X);
    room.done(orin, review, X, "problem");
    room.end(orin, review);
    room.send(yuna, work, Z);
    room.end(yuna, root);
    expect(room.record(work).sentBack?.commit).toBe(Z);
    expect(unapprovedHead(room.ledger, new Set([Z]), Z).map(({ itemId }) => itemId)).toEqual([
      work,
    ]);
  });

  it("holds nothing for work the pull request does not carry, or work nobody reviews", () => {
    const { room, review } = reviewed(X);
    room.done(orin, review, X, "approve");
    expect(unapprovedHead(room.ledger, new Set([W]), W)).toEqual([]);
    const lone = new Room();
    const root = lone.owner(yuna);
    const work = lone.given(yuna, haru, root);
    lone.end(yuna, root);
    lone.done(haru, work, W);
    expect(unapprovedHead(lone.ledger, new Set([W, Z]), Z)).toEqual([]);
  });
});
