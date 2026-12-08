import { describe, expect, it } from "vitest";

import { liftsOwnProblem } from "../src/work-record-closed-review.js";
import { finishWork } from "../src/work-record-moves.js";
import { foldWorkLedger, OWNER, type WorkAgent, type WorkParty } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

// ADR-0771 decision 3: a reviewer lifts its own problem after its review closed (pli_7385e04c).
const FIX = "a".repeat(40);
const BEFORE = "b".repeat(40);
const later = new Date(Date.parse(at) + 60_000).toISOString();

/**
 * pli_800a1a52 as it stood: Orin's review of Juno's work for Haru found a problem, Juno took that
 * review's result and closed it, then gave its result on the fix, which Orin's problem still holds.
 */
function heldByClosedProblem(): { room: Room; itemId: string; review: string } {
  const room = new Room();
  const root = room.owner(haru);
  const itemId = room.given(haru, juno, root);
  const review = room.review(juno, orin, itemId, itemId);
  expect(room.done(orin, review, BEFORE, "problem").ok).toBe(true);
  expect(room.done(juno, review).ok).toBe(true);
  expect(room.record(review).state).toBe("done");
  expect(room.done(juno, itemId, FIX).ok).toBe(true);
  return { room, itemId, review };
}

const approve = (
  room: Room,
  review: string,
  by: WorkAgent,
  commit: string | null,
  onMain: boolean,
  verdict: "approve" | "problem" = "approve",
) =>
  room.apply(
    finishWork(room.ledger, {
      itemId: review,
      by,
      turnItemId: null,
      result: { commit, branch: null, verdict, messageDigest: null },
      now: later,
      onMain,
    }),
  );
const take = (room: Room, itemId: string) =>
  room.apply(
    finishWork(room.ledger, {
      itemId,
      by: haru,
      turnItemId: null,
      result: { commit: null, branch: null, verdict: null, messageDigest: null },
      now: later,
    }),
  );
const refusal = (move: ReturnType<Room["apply"]>) => (move.ok ? "ok" : move.code);

describe("a reviewer lifts its own problem on a closed review (ADR-0771 decision 3)", () => {
  it("lets the held result close once the reviewer approves a commit main holds", () => {
    const { room, itemId, review } = heldByClosedProblem();
    expect(refusal(take(room, itemId))).toBe("work_not_approved");
    const before = room.record(review);
    expect(refusal(approve(room, review, orin, FIX, true))).toBe("ok");
    const after = room.record(review);
    expect(after).toMatchObject({ state: "done", revision: before.revision + 1 });
    expect(after.verdicts.at(-1)).toEqual({ by: orin, verdict: "approve", commit: FIX, at: later });
    expect(after.result).toEqual(before.result);
    expect(refusal(take(room, itemId))).toBe("ok");
    expect(room.record(itemId).state).toBe("done");
  });

  it("calls whoever waits for the reviewed result, as an open review's approval does", () => {
    const { room, itemId, review } = heldByClosedProblem();
    const root = room.record(itemId).parentId!;
    const called = room.record(root).callRevision;
    expect(refusal(approve(room, review, orin, FIX, true))).toBe("ok");
    expect(room.record(root)).toMatchObject({ with: haru, callRevision: called + 1 });
    expect(room.ledger.causes.get(root)).toBe("ready");
  });

  it("is refused for a commit main does not hold, or none", () => {
    const { room, itemId, review } = heldByClosedProblem();
    const before = room.ledger;
    expect(refusal(approve(room, review, orin, FIX, false))).toBe("work_lift_off_main");
    expect(refusal(approve(room, review, orin, null, true))).toBe("work_lift_off_main");
    expect(room.ledger).toBe(before);
    expect(refusal(take(room, itemId))).toBe("work_not_approved");
  });

  it("is refused to anyone whose last word there is not a problem", () => {
    const { room, review } = heldByClosedProblem();
    expect(refusal(approve(room, review, yuna, FIX, true))).toBe("work_ended");
    expect(refusal(approve(room, review, orin, FIX, true))).toBe("ok");
    // Lifted once, the problem is gone, so the review takes nothing more.
    expect(refusal(approve(room, review, orin, FIX, true))).toBe("work_ended");
  });

  it("takes no other verdict: a problem again stays refused as ended work", () => {
    const { room, review } = heldByClosedProblem();
    expect(refusal(approve(room, review, orin, FIX, true, "problem"))).toBe("work_ended");
  });

  it("is refused once the reviewed work ended", () => {
    const { room, itemId, review } = heldByClosedProblem();
    expect(room.drop(haru, itemId).ok).toBe(true);
    expect(refusal(approve(room, review, orin, FIX, true))).toBe("work_ended");
  });

  it("leaves an open review to the moves it always had", () => {
    const room = new Room();
    const root = room.owner(haru);
    const itemId = room.given(haru, juno, root);
    const review = room.review(juno, orin, itemId, itemId);
    expect(refusal(approve(room, review, orin, FIX, false))).toBe("ok");
    expect(room.record(review).state).toBe("open");
  });
});

describe("the fold keeps a closed record as it ended but for that approval", () => {
  it("skips any other change of a closed review", () => {
    const { room, review } = heldByClosedProblem();
    const closed = room.record(review);
    const word = { by: orin, verdict: "approve" as const, commit: FIX, at: later };
    const changed = (record: typeof closed, by: WorkParty = orin) =>
      foldWorkLedger(
        [{ type: "plan.work.changed", payload: { record, cause: "done", by } }],
        room.ledger,
      ).records.get(review);
    const next = { ...closed, revision: closed.revision + 1 };
    expect(changed({ ...next, verdicts: [...closed.verdicts, word] })?.revision).toBe(
      next.revision,
    );
    for (const record of [
      { ...next, verdicts: [...closed.verdicts, word], with: yuna },
      { ...next, verdicts: [...closed.verdicts, word], state: "open" as const },
      { ...next, verdicts: [...closed.verdicts, { ...word, by: yuna }] },
      { ...next, verdicts: [...closed.verdicts, { ...word, commit: null }] },
      { ...next, verdicts: [...closed.verdicts, word, word] },
      { ...next, verdicts: [{ ...closed.verdicts[0]!, commit: FIX }, word] },
    ])
      expect(changed(record)).toBe(closed);
  });

  it("skips the approval when the change's writer is not the reviewer it names", () => {
    const { room, review } = heldByClosedProblem();
    const closed = room.record(review);
    const word = { by: orin, verdict: "approve" as const, commit: FIX, at: later };
    const next = { ...closed, revision: closed.revision + 1, verdicts: [...closed.verdicts, word] };
    for (const by of [yuna, OWNER])
      expect(
        foldWorkLedger(
          [{ type: "plan.work.changed", payload: { record: next, cause: "done", by } }],
          room.ledger,
        ).records.get(review),
      ).toBe(closed);
  });

  it("takes it only on a review that closed as done", () => {
    const { room, review } = heldByClosedProblem();
    const closed = room.record(review);
    const word = { by: orin, verdict: "approve" as const, commit: FIX, at: later };
    const next = { ...closed, revision: closed.revision + 1, verdicts: [...closed.verdicts, word] };
    expect(liftsOwnProblem(closed, next, orin)).toBe(true);
    expect(liftsOwnProblem({ ...closed, reviews: null }, { ...next, reviews: null }, orin)).toBe(
      false,
    );
    expect(
      liftsOwnProblem({ ...closed, state: "cancelled" }, { ...next, state: "cancelled" }, orin),
    ).toBe(false);
  });
});
