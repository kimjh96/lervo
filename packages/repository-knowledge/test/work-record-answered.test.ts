import { describe, expect, it } from "vitest";

import { answeredKey, PROBLEMS_REMEMBERED } from "../src/work-record.js";
import { juno, orin, Room, yuna } from "./work-record-fixture.js";

const SECOND = "b".repeat(40);

/**
 * pli_dddb9e67 (Orin, #1588): a list shows each problem given since its holder last answered the
 * record, and says which of them lost their reason, so the ledger keeps both per record.
 */
describe("the problems a record was given and its holder's last answer", () => {
  it("keeps each problem a review gave, on the review and on the work, until a result answers it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(juno, orin, work, work);
    expect(room.done(orin, review, null, "problem")).toMatchObject({ ok: true });
    // The review's own change is its verdict, a change of cause `done`; the work is called for it.
    expect(room.ledger.causes.get(review)).toBe("done");
    expect(room.ledger.problemsGiven.get(review)).toEqual([
      { revision: room.record(review).revision, by: orin },
    ]);
    expect(room.ledger.causes.get(work)).toBe("problem");
    const problem = room.record(work).revision;
    expect(room.ledger.problemsGiven.get(work)).toEqual([{ revision: problem, by: orin }]);
    expect(room.ledger.answered.get(answeredKey(work, juno))).toBeUndefined();
    // A result given answers the work, as a result sent back does: the problem before it is answered.
    expect(room.done(juno, work, SECOND)).toMatchObject({ ok: true });
    expect(room.ledger.causes.get(work)).toBe("done");
    const answered = room.ledger.answered.get(answeredKey(work, juno));
    expect(answered).toBe(room.record(work).revision);
    expect(answered).toBeGreaterThan(problem);
  });

  it("remembers only the newest problems of a record", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const revisions: number[] = [];
    for (let round = 0; round <= PROBLEMS_REMEMBERED; round += 1) {
      const review = room.review(juno, orin, work, work);
      expect(room.done(orin, review, null, "problem")).toMatchObject({ ok: true });
      revisions.push(room.record(work).revision);
    }
    const remembered = room.ledger.problemsGiven.get(work)!;
    expect(remembered.map(({ revision }) => revision)).toEqual(
      revisions.slice(-PROBLEMS_REMEMBERED),
    );
  });
});
