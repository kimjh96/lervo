import { describe, expect, it } from "vitest";

import { recordWait } from "../src/work-record-wait-of.js";
import { juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_06d53379 on 2026-12-06: the worker's review approved before any result, the requester sent
 * the first result back, and the second, without a commit, was covered by no approval while the
 * review was closed.
 */
function uncoveredResult() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  const review = room.review(juno, orin, work, work);
  expect(room.done(orin, review, null, "approve").ok).toBe(true);
  expect(room.done(juno, work).ok).toBe(true);
  expect(room.send(yuna, work).ok).toBe(true);
  expect(room.done(juno, work).ok).toBe(true);
  return { room, root, work, review };
}

const shownIn = (move: ReturnType<Room["end"]>) =>
  move.ok ? move.events.filter(({ type }) => type === "plan.work.shown").length : -1;

describe("the wait of a record (ADR-0737)", () => {
  it("names a result no approval covers while no review is open, and a new review ends it", () => {
    const { room, root, work, review } = uncoveredResult();
    expect(room.record(work)).toMatchObject({ with: yuna, state: "open" });
    expect(recordWait(room.ledger, room.record(work))).toBe("approval");
    // Its review is closed, so sending it back is refused; a new review is the way.
    expect(room.send(yuna, review)).toMatchObject({ ok: false, code: "work_ended" });
    room.review(yuna, orin, root, work);
    expect(recordWait(room.ledger, room.record(work))).toBe("review");
  });

  it("does not show a result again after a turn for the owner's words (pli_c9fdfb64)", () => {
    const { room, root, work } = uncoveredResult();
    room.end(yuna, root);
    const after = room.record(root);
    // The owner writes again; that turn is shown nothing, and the result is not unseen again.
    room.owner(yuna);
    room.end(yuna, root, { shown: [] });
    expect(room.record(root)).toMatchObject({ urgent: false });
    // Only the owner's message changed it: no call to show the same result, and no step of rule 2.
    expect(room.record(root)).toMatchObject({ again: false });
    expect(room.record(root).revision).toBe(after.revision + 1);
    expect(recordWait(room.ledger, room.record(root))).toBe("record");
    expect(room.record(work)).toMatchObject({ with: yuna, state: "open" });
  });

  it("writes what a holder was shown only when its revision or wait changes", () => {
    const { room, root } = uncoveredResult();
    expect(shownIn(room.end(yuna, root))).toBe(1);
    expect(shownIn(room.end(yuna, root))).toBe(0);
  });

  it("does not judge by rule 2 a turn on a record that waits for its approval", () => {
    const { room, work } = uncoveredResult();
    // Its call is delivered, so nothing but the wait keeps rule 2 from judging the end.
    room.deliver({ itemId: work, revision: room.record(work).callRevision, agent: yuna });
    room.end(yuna, work, { shown: [] });
    expect(room.record(work)).toMatchObject({ with: yuna, again: false, state: "open" });
  });

  it("names the landing of an approved commit only when Git was read", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const commit = "d".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    const record = room.record(work);
    expect(recordWait(room.ledger, record)).toBeNull();
    expect(recordWait(room.ledger, record, new Set())).toBe("landing");
    expect(recordWait(room.ledger, record, new Set([commit]))).toBeNull();
  });
});
