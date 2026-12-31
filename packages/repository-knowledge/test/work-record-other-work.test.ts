import { describe, expect, it } from "vitest";

import { foldWorkLedger } from "../src/work-record.js";
import { approvedAsOtherWork } from "../src/work-record-other-work.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const bora = agent("bora");
const approved = "a".repeat(40);
const head = "b".repeat(40);

/** Juno's work, approved by Orin at `approved`, beside Haru's work with a review by Orin. */
function twoWorks() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  expect(room.done(orin, room.review(juno, orin, work, work), approved, "approve").ok).toBe(true);
  const other = room.given(yuna, haru, root);
  const review = room.review(haru, orin, other, other);
  const says = () => approvedAsOtherWork(room.ledger, approved, [head]);
  return { room, root, work, other, review, says };
}

describe("commits approved as other work (pli_a4486fed)", () => {
  it("are those another work's review approves", () => {
    const { room, review, says } = twoWorks();
    expect(says()).toBe(false);
    room.done(orin, review, head, "approve");
    expect(says()).toBe(true);
  });

  it("are not those a problem stands on", () => {
    const { room, other, review, says } = twoWorks();
    room.done(orin, review, head, "approve");
    room.done(bora, room.review(haru, bora, other, other), head, "problem");
    expect(says()).toBe(false);
  });

  it("are not those also judged for the approved work, or for work under it", () => {
    const same = twoWorks();
    same.room.done(orin, same.review, head, "approve");
    same.room.done(bora, same.room.review(juno, bora, same.work, same.work), head, "approve");
    expect(same.says()).toBe(false);

    const under = twoWorks();
    under.room.done(orin, under.review, head, "approve");
    under.room.done(haru, under.room.given(juno, haru, under.work), head);
    expect(under.says()).toBe(false);
  });

  it("are not those approved for the work the approved work is part of", () => {
    const { room, work } = twoWorks();
    const part = room.given(juno, haru, work);
    const inPart = "d".repeat(40);
    room.done(orin, room.review(haru, orin, part, part), inPart, "approve");
    room.done(orin, room.review(juno, orin, work, work), head, "approve");
    expect(approvedAsOtherWork(room.ledger, inPart, [head])).toBe(false);
  });

  it("are not those pushed for the approved work", () => {
    const { room, work, review, says } = twoWorks();
    room.done(orin, review, head, "approve");
    room.ledger = foldWorkLedger(
      [
        {
          type: "plan.work.pushed",
          payload: { itemId: work, commit: head, ref: "refs/heads/second", landedRevision: null },
        },
      ],
      room.ledger,
    );
    expect(says()).toBe(false);
  });

  it("are none when no review names the approved commit", () => {
    const { room, review } = twoWorks();
    room.done(orin, review, head, "approve");
    expect(approvedAsOtherWork(room.ledger, "c".repeat(40), [head])).toBe(false);
  });
});
