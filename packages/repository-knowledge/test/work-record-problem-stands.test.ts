import { describe, expect, it } from "vitest";

import { problemStands } from "../src/work-record-approval.js";
import type { WorkAgent } from "../src/work-record.js";
import { agent, juno, orin, Room, yuna } from "./work-record-fixture.js";

const FIX = "b".repeat(40);
const bora = agent("bora");

/**
 * pli_d1b5974c: a list named problems a later review had already approved as if they still stood,
 * since a parent its reviews call answers nothing itself. Orin finds a problem in Juno's work.
 */
function problemGiven() {
  const room = new Room();
  const root = room.owner(yuna);
  const parent = room.given(yuna, juno, root);
  const work = room.given(juno, juno, parent);
  const review = room.review(juno, orin, parent, work);
  expect(room.done(orin, review, null, "problem").ok).toBe(true);
  const at = room.record(review).verdicts[0]!.at;
  const stands = (itemId: string, by: WorkAgent = orin, when: string | null = at) =>
    problemStands(room.ledger, room.record(itemId), { agentId: by.agentId, at: when });
  return { room, parent, work, review, at, stands };
}

describe("whether a problem still stands (pli_d1b5974c)", () => {
  it("ends on every record it called once its reviewer approves the work in a later review", () => {
    const { room, parent, work, review, stands } = problemGiven();
    expect([parent, review].map((itemId) => stands(itemId))).toEqual([true, true]);
    const again = room.review(juno, orin, parent, work);
    // A review that only opened answers nothing.
    expect(stands(parent)).toBe(true);
    expect(room.done(orin, again, FIX, "approve").ok).toBe(true);
    expect([parent, work, review].map((itemId) => stands(itemId))).toEqual([false, false, false]);
    // The same for one whose reason was lost, so its time is not known.
    expect(stands(parent, orin, null)).toBe(false);
  });

  it("stays when only another reviewer approves the work", () => {
    const { room, parent, work, stands } = problemGiven();
    expect(room.done(bora, room.review(juno, bora, parent, work), FIX, "approve").ok).toBe(true);
    expect(stands(parent)).toBe(true);
  });

  it("stays while its reviewer approves other work under the same record", () => {
    const { room, parent, stands } = problemGiven();
    const other = room.given(juno, juno, parent);
    expect(room.done(orin, room.review(juno, orin, parent, other), FIX, "approve").ok).toBe(true);
    expect([stands(parent), stands(parent, orin, null)]).toEqual([true, true]);
  });

  it("stays when the approval came before it, and ends only the problem before an approval", () => {
    const { room, parent, work, stands } = problemGiven();
    expect(room.done(orin, room.review(juno, orin, parent, work), FIX, "approve").ok).toBe(true);
    const last = room.review(juno, orin, parent, work);
    expect(room.done(orin, last, null, "problem").ok).toBe(true);
    const later = room.record(last).verdicts[0]!.at;
    expect([stands(parent), stands(parent, orin, later)]).toEqual([false, true]);
    expect(stands(parent, orin, null)).toBe(true);
  });

  it("stays when the approving review was dropped, as its approval counts for nothing", () => {
    const { room, parent, work, stands } = problemGiven();
    const again = room.review(juno, orin, parent, work);
    expect(room.done(orin, again, FIX, "approve").ok).toBe(true);
    expect(room.drop(juno, again).ok).toBe(true);
    expect(stands(parent)).toBe(true);
  });

  it("stays when the review it was said in is not found", () => {
    const { parent, stands } = problemGiven();
    expect(stands(parent, bora, null)).toBe(true);
    expect(stands(parent, orin, "2020-01-01T00:00:00.000Z")).toBe(true);
  });
});
