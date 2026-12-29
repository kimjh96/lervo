// A result that comes back while the work it is under still waits for its worker's own later steps
// (pli_e76f9a99). On 2026-12-29 two approvals stayed untold for over an hour behind such steps.
import { describe, expect, it } from "vitest";

import { dropWork } from "../src/work-record-drop.js";
import { handWait } from "../src/work-record-waits.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const A = "a".repeat(40);
const later = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();

/** Haru's work with a review by Orin under it, and nothing left to call. */
function reviewed() {
  const room = new Room();
  const work = room.given(yuna, haru, room.owner(yuna), "fix the button");
  room.calls();
  const review = room.review(haru, orin, work, work);
  room.calls();
  return { room, work, review };
}

describe("a result beside the worker's own later steps", () => {
  it("calls the worker at once, and once", () => {
    const { room, work, review } = reviewed();
    const look = room.given(haru, haru, work, "count for a day after the release");
    room.calls();
    room.done(orin, review, A, "approve", review);
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(room.calls()).toEqual([]);
    expect(room.record(look).state).toBe("open");
  });

  it("calls when the work comes after another record of the worker's", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const before = room.given(yuna, haru, root, "the pull request");
    room.calls();
    const move = room.assign(yuna, haru, root, "the check", [before]);
    const work = move.ok ? move.itemId! : "";
    const review = room.review(haru, orin, work, work);
    room.calls();
    room.done(orin, review, A, "approve", review);
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("calls while the worker's own step waits for a time it handed Lervo", () => {
    const { room, work, review } = reviewed();
    const look = room.given(haru, haru, work, "count for a day after the release");
    room.apply(
      handWait(room.ledger, { itemId: look, agent: haru, on: "time", now: at, until: later(600) }),
    );
    room.calls();
    room.done(orin, review, A, "approve", review);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still waits for what another agent owes there, and then brings every result at once", () => {
    const { room, work, review } = reviewed();
    const second = room.given(haru, juno, work, "the other half");
    room.given(haru, haru, work, "count for a day after the release");
    room.calls();
    room.done(orin, review, A, "approve", review);
    expect(room.calls()).toEqual([]);
    room.done(juno, second, A, null, second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("does not call for a step the worker ended itself, nor for a result it took", () => {
    const { room, work, review } = reviewed();
    const first = room.given(haru, haru, work, "a step");
    room.given(haru, haru, work, "a later step");
    room.calls();
    room.done(orin, review, A, "approve", review);
    room.calls();
    room.done(haru, review, null, null, work);
    room.done(haru, first, A, null, first);
    expect(room.calls()).toEqual([]);
  });

  it("calls once the other agent's work is dropped, for the result that came before", () => {
    const { room, work, review } = reviewed();
    const second = room.given(haru, juno, work, "the other half");
    room.given(haru, haru, work, "count for a day after the release");
    room.calls();
    room.done(orin, review, A, "approve", review);
    expect(room.calls()).toEqual([]);
    room.drop(haru, second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("does not call again while the results it told of are not all taken", () => {
    const { room, work, review } = reviewed();
    const second = room.review(haru, juno, work, work);
    const step = room.given(haru, haru, work, "a step");
    room.given(haru, haru, work, "a later step");
    room.calls();
    room.done(orin, review, A, "approve", review);
    room.done(juno, second, A, "approve", second);
    expect(room.calls()).toEqual([`haru:${work}`]);
    room.done(haru, step, A, null, step);
    expect(room.calls()).toEqual([]);
    room.done(haru, review, null, null, step);
    expect(room.calls()).toEqual([]);
  });

  it("does not call the worker for a result it drops in the turn that showed it", () => {
    const { room, work, review } = reviewed();
    const second = room.review(haru, juno, work, work);
    room.given(haru, haru, work, "count for a day after the release");
    room.calls();
    room.done(orin, review, A, "approve", review);
    room.done(juno, second, A, "approve", second);
    expect(room.calls()).toEqual([`haru:${work}`]);
    room.apply(dropWork(room.ledger, { by: haru, itemId: review, aside: false, turnItemId: work }));
    expect(room.record(review).state).not.toBe("open");
    expect(room.calls()).toEqual([]);
  });
});
