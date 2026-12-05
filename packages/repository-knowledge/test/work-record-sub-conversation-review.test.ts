import { describe, expect, it } from "vitest";

import { agent, Room, yuna } from "./work-record-fixture.js";

// pli_dc3a7f4a replays pli_18e385d1: an agent asked for a review from a sub-conversation. Each
// verdict went to the requester's session there. Only its second send-back, which named no new
// commit, went up by rule 2: to the same agent in the parent conversation, then to that one's lead.
const eren = agent("eren");
const erenBelow = agent("eren", "wsp_below");
const orinBelow = agent("orin", "wsp_below");

/** Eren's work given to Eren below, which asks Orin there for a review; Orin finds a problem. */
function reviewBelow() {
  const room = new Room();
  const root = room.owner(yuna);
  const lead = room.given(yuna, eren, root, "lead");
  const below = room.given(eren, erenBelow, lead, "card");
  const review = room.given(erenBelow, orinBelow, below, "review");
  expect(room.done(orinBelow, review, null, "problem").ok).toBe(true);
  return { room, lead, below, review };
}

describe("a review asked in a sub-conversation", () => {
  it("brings each verdict to the requester's session in that conversation", () => {
    const { room, below, review } = reviewBelow();
    expect(room.record(review).with).toEqual(erenBelow);
    expect(room.calls()).toContain(`eren:${below}`);
    expect(room.send(erenBelow, review).ok).toBe(true);
    expect(room.record(review).with).toEqual(orinBelow);
    expect(room.done(orinBelow, review, null, "problem").ok).toBe(true);
    expect(room.record(review).with).toEqual(erenBelow);
    // A second send-back that names the requester's new fix stays with the reviewer.
    expect(room.send(erenBelow, review, "a".repeat(40)).ok).toBe(true);
    expect(room.record(review).with).toEqual(orinBelow);
    expect(room.done(orinBelow, review, null, "problem").ok).toBe(true);
    expect(room.record(review).with).toEqual(erenBelow);
  });

  it("sends a second send-back with no new commit one step up, and says it in the move", () => {
    const { room, review } = reviewBelow();
    room.send(erenBelow, review);
    room.done(orinBelow, review, null, "problem");
    const again = room.send(erenBelow, review);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    const up = again.events.filter(
      (event) => event.type === "plan.work.changed" && event.payload.cause === "up",
    );
    expect(up).toHaveLength(1);
    expect(room.record(review).with).toEqual(eren);
    // The parent conversation's Eren is called, stays silent, and it goes to Yuna, who asked it.
    expect(room.calls()).toContain(`eren:${review}`);
    room.end(eren, review);
    expect(room.record(review).with).toEqual(yuna);
  });
});
