import { describe, expect, it } from "vitest";

import { SEND_BACKS_WITHOUT_A_COMMIT } from "../src/work-record-answers.js";
import { agent, Room, yuna } from "./work-record-fixture.js";

// pli_dc3a7f4a replays pli_18e385d1: an agent asked for a review from a sub-conversation. Each
// verdict went to the requester's session there. A send-back that rule 2 stops, one more
// than results without a commit go back (ADR-0905), goes up: to the same agent in the parent conversation, then to that one's lead.
const eren = agent("eren");
const erenBelow = agent("eren", "wsp_below");
const orinBelow = agent("orin", "wsp_below");

/** Sends the review back as often as a result without a commit goes back, each answered again. */
function sendBackUntilTheLast(room: Room, review: string) {
  for (let round = 0; round < SEND_BACKS_WITHOUT_A_COMMIT; round += 1) {
    room.send(erenBelow, review);
    expect(room.record(review).with).toEqual(orinBelow);
    room.done(orinBelow, review, null, "problem");
  }
}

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

  it("sends the send-back after the last one that stays below one step up, and says it in the move", () => {
    const { room, review } = reviewBelow();
    sendBackUntilTheLast(room, review);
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

  // pli_78fbc400: Lervo offered Yuna the sent-up result to take, and then refused her `done`.
  it("lets whoever it went up to take it with done, and not by leaving it", () => {
    const { room, review } = sentUpToYuna();
    const taken = room.done(yuna, review, null, null, null);
    expect(taken.ok).toBe(true);
    expect(room.record(review).state).toBe("done");
  });

  it("sends it on to the owner when whoever it went up to only leaves it", () => {
    const { room, review } = sentUpToYuna();
    expect(room.calls()).toContain(`yuna:${review}`);
    room.end(yuna, review);
    expect(room.record(review)).toMatchObject({ state: "open", with: { kind: "owner" } });
  });

  it("still refuses a take from an agent the result never went up to", () => {
    const { room, review } = sentUpToYuna();
    const refused = room.done(orinBelow, review, null, null, null);
    expect(refused).toMatchObject({ ok: false, code: "work_not_yours" });
    const below = room.done(erenBelow, review, null, null, null);
    expect(below).toMatchObject({ ok: false, code: "work_not_yours" });
  });
});

/** The review sent back once more than it goes back without a commit, left by Eren above, held by Yuna. */
function sentUpToYuna() {
  const { room, review } = reviewBelow();
  sendBackUntilTheLast(room, review);
  room.send(erenBelow, review);
  room.calls();
  room.end(eren, review);
  expect(room.record(review).with).toEqual(yuna);
  return { room, review };
}
