import { describe, expect, it } from "vitest";

import { agent, at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const A = "a".repeat(40);
const M = "b".repeat(40);

/** Yuna's work given to Haru; Haru's turn for it runs. */
function haruWorks(): { room: Room; work: string } {
  const room = new Room();
  const work = room.given(yuna, haru, room.owner(yuna), "merge #995");
  room.calls();
  return { room, work };
}

function self(room: Room, to: ReturnType<typeof agent>, parentId: string | null, title: string) {
  const move = room.assignExact({
    by: haru,
    to,
    parentId,
    title,
    doneWhen: "done",
    after: [],
    now: at,
  });
  if (!move.ok) throw new Error(move.code);
  return move.itemId;
}

describe("where new work goes (ADR-0700)", () => {
  it("is a record of its own when no parent is named, so the turn's record still closes (case 2)", () => {
    const { room, work } = haruWorks();
    // In the turn for #995, Haru gives an unrelated main failure to Juno, then a conflict to Orin.
    const failure = room.given(haru, juno, null, "main test failure");
    const conflict = room.given(haru, orin, null, "conflict in serve.rs");
    expect(room.record(failure).parentId).toBeNull();
    expect(room.record(conflict).parentId).toBeNull();
    expect(room.done(haru, work)).toMatchObject({ ok: true });
    expect(room.record(work).with).toEqual(yuna);
    // Their results still come back to Haru, each by itself.
    room.calls();
    room.done(juno, failure);
    expect(room.calls()).toEqual([`haru:${failure}`]);
    expect(room.record(failure).with).toEqual(haru);
  });

  it("never reads another sub-conversation's result as the turn's record's review (case 3)", () => {
    const { room, work } = haruWorks();
    const here = agent("haru", "wsp_one");
    const other = agent("haru", "wsp_two");
    // Two sub-conversations opened in one turn: one is a step of this work, one is not.
    const step = self(room, here, work, "a step of this work");
    const unrelated = self(room, other, null, "another item's work");
    expect(room.record(step).parentId).toBe(work);
    expect(room.record(unrelated).parentId).toBeNull();
    // The unrelated one is reviewed on its PR head and reports its merge commit.
    const review = room.review(other, orin, unrelated, unrelated);
    expect(room.record(review).parentId).toBe(unrelated);
    expect(room.done(orin, review, A, "approve")).toMatchObject({ ok: true });
    expect(room.done(other, unrelated, M)).toMatchObject({ ok: true });
    expect(room.done(here, step)).toMatchObject({ ok: true });
    expect(room.done(haru, work)).toMatchObject({ ok: true });
    expect(room.record(step).state).toBe("done");
    expect(room.record(unrelated)).toMatchObject({ state: "open", with: haru });
  });

  it("says work under a record waits for its own review, not that it reviews the record", () => {
    const { room, work } = haruWorks();
    const step = room.given(haru, juno, work, "a step");
    const review = room.review(haru, orin, work, step);
    expect(room.record(review).parentId).toBe(work);
    room.done(orin, review, A, "problem");
    room.done(juno, step, M);
    expect(room.done(haru, work)).toMatchObject({
      code: "work_result_unapproved",
      involves: [step],
    });
  });

  it("goes under a named record only when the caller works on it or on one above it", () => {
    const { room, work } = haruWorks();
    const step = room.given(haru, juno, work, "a step");
    expect(room.assign(orin, juno, work)).toMatchObject({
      code: "work_parent_not_yours",
      itemId: work,
    });
    expect(room.assign(haru, orin, `pli_${"f".repeat(24)}`)).toMatchObject({
      code: "work_unknown",
    });
    // Named by the step Juno works on, Haru's new work goes under Haru's own record.
    const sibling = room.given(haru, orin, step, "a sibling");
    expect(room.record(sibling).parentId).toBe(work);
  });

  it("refuses a retry that names a parent while the same work is open without one", () => {
    const { room, work } = haruWorks();
    const request = { by: haru, to: juno, title: "a step", doneWhen: "done", after: [], now: at };
    const alone = room.assignExact({ ...request, parentId: null });
    expect(alone.ok).toBe(true);
    const earlier = alone.ok ? alone.itemId : "";
    // The retry with --parent says which record is in the way instead of passing on it.
    expect(room.assignExact({ ...request, parentId: work })).toMatchObject({
      ok: false,
      code: "work_open_elsewhere",
      itemId: earlier,
      involves: [earlier],
    });
    expect(room.record(earlier).parentId).toBeNull();
    // A parent the caller does not work on is refused before the same work is looked for.
    expect(room.assignExact({ ...request, by: haru, parentId: room.owner(orin) })).toMatchObject({
      code: "work_parent_not_yours",
    });
    // The same request with the same parent is still the record already open.
    expect(room.assignExact({ ...request, parentId: null })).toMatchObject({
      ok: true,
      itemId: earlier,
      events: [],
    });
    // Dropped and given again, it goes under the record, which then waits for it.
    expect(room.drop(haru, earlier)).toMatchObject({ ok: true });
    const step = room.assignExact({ ...request, parentId: work });
    expect(step.ok && room.record(step.itemId).parentId).toBe(work);
    expect(room.done(haru, work)).toMatchObject({ code: "work_waits" });
  });

  it("goes under the caller's record that --after names, and stands alone otherwise", () => {
    const { room, work } = haruWorks();
    const first = room.given(haru, juno, work, "first");
    const next = room.assign(haru, orin, null, "next", [first]);
    expect(next.ok && room.record(next.itemId).parentId).toBe(work);
    const elsewhere = room.given(yuna, orin, room.owner(yuna), "Yuna's");
    const after = room.assign(haru, juno, null, "after Yuna's", [elsewhere]);
    expect(after.ok && room.record(after.itemId).parentId).toBeNull();
  });

  it("may go to an agent above the turn's record only as a record of its own", () => {
    const { room, work } = haruWorks();
    expect(room.assign(haru, yuna, work)).toMatchObject({ code: "work_upward" });
    const own = room.given(haru, yuna, null, "a question for Yuna's role");
    expect(room.record(own)).toMatchObject({ parentId: null, requester: haru, worker: yuna });
  });

  it("counts only a review's verdict for a record, never a verdict of work under it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const review = room.review(yuna, orin, root, root);
    expect(room.record(review).parentId).toBe(root);
    const step = room.given(yuna, juno, root, "a step");
    room.done(orin, review, A, "problem");
    room.done(juno, step, A, "approve");
    expect(room.done(yuna, root, A)).toMatchObject({
      code: "work_not_approved",
      involves: [review],
    });
  });
});
