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
  const says = (between: readonly string[] = []) =>
    approvedAsOtherWork(room.ledger, approved, [head], between);
  return { room, root, work, other, review, says };
}

/** The ledger once a push made for the work named the commit. */
const pushedFor = (room: Room, itemId: string, commit: string) =>
  foldWorkLedger(
    [
      {
        type: "plan.work.pushed",
        payload: { itemId, commit, ref: "refs/heads/second", landedRevision: null },
      },
    ],
    room.ledger,
  );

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
    expect(approvedAsOtherWork(room.ledger, inPart, [head], [])).toBe(false);
  });

  it("are not those pushed for the approved work", () => {
    const { room, work, review, says } = twoWorks();
    room.done(orin, review, head, "approve");
    room.ledger = pushedFor(room, work, head);
    expect(says()).toBe(false);
  });

  it.each(["result", "problem", "push"] as const)(
    "are not enough when a %s names more of the approved work landed in between",
    (by) => {
      const { room, work, review, says } = twoWorks();
      room.done(orin, review, head, "approve");
      const more = "e".repeat(40);
      expect(says([more])).toBe(true);
      if (by === "result") room.done(haru, room.given(juno, haru, work), more);
      else if (by === "problem") room.done(bora, room.review(juno, bora, work, work), more, by);
      else room.ledger = pushedFor(room, work, more);
      expect(says([more])).toBe(false);
      expect(says([])).toBe(true);
    },
  );

  it("are enough when what landed in between is named by other work alone", () => {
    const { room, root, review, says } = twoWorks();
    room.done(orin, review, head, "approve");
    const third = "e".repeat(40);
    room.done(haru, room.given(yuna, haru, root), third);
    expect(says([third])).toBe(true);
  });

  it("are none when no review names the approved commit", () => {
    const { room, review } = twoWorks();
    room.done(orin, review, head, "approve");
    expect(approvedAsOtherWork(room.ledger, "c".repeat(40), [head], [])).toBe(false);
  });
});
