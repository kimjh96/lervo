import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { finishWork, handWork } from "../src/work-record-moves.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

// ADR-0771: what the owner's delegate does with work whose worker is gone (pli_2e58b9df).
const APPROVED = "a".repeat(40);
const OTHER = "b".repeat(40);

/**
 * pli_86a2d925 as it stood: Haru gave Juno work, Orin's review approved Juno's fix, Juno gave its
 * result without naming that commit, and then Haru and Juno were gone.
 */
function orphanedResult(): { room: Room; itemId: string } {
  const room = new Room();
  const root = room.owner(haru);
  const itemId = room.given(haru, juno, root);
  const review = room.review(juno, orin, itemId, itemId);
  expect(room.done(orin, review, APPROVED, "approve").ok).toBe(true);
  expect(room.done(juno, itemId).ok).toBe(true);
  expect(room.gone(haru, haru).ok).toBe(true);
  expect(room.gone(juno, juno).ok).toBe(true);
  expect(room.record(itemId)).toMatchObject({ with: OWNER, worker: juno, state: "open" });
  expect(room.record(itemId).result?.commit).toBeNull();
  return { room, itemId };
}

/** pli_3274dbe5 as it stood: work the owner gave Juno, whose conversation is gone. */
function orphanedWork(): { room: Room; itemId: string } {
  const room = new Room();
  const itemId = room.owner(juno);
  expect(room.gone(juno, juno).ok).toBe(true);
  expect(room.record(itemId)).toMatchObject({ with: OWNER, worker: juno, result: null });
  return { room, itemId };
}

const take = (
  room: Room,
  itemId: string,
  by: WorkAgent,
  commit: string | null,
  onMain: boolean,
  ownerDelegate = true,
) =>
  room.apply(
    finishWork(room.ledger, {
      itemId,
      by,
      turnItemId: null,
      result: { commit, branch: onMain ? "main" : null, verdict: null, messageDigest: null },
      now: at,
      ownerDelegate,
      onMain,
    }),
  );
const hand = (room: Room, itemId: string, by: WorkAgent, to: WorkAgent, ownerDelegate?: boolean) =>
  room.apply(
    handWork(room.ledger, {
      itemId,
      by,
      to,
      ...(ownerDelegate === undefined ? {} : { ownerDelegate }),
    }),
  );
const refusal = (move: ReturnType<Room["apply"]>) => (move.ok ? "ok" : move.code);

describe("the delegate closes a result whose review approved a commit it does not name (ADR-0771)", () => {
  it("is refused without the commit, as pli_86a2d925 was", () => {
    const { room, itemId } = orphanedResult();
    expect(refusal(take(room, itemId, yuna, null, false))).toBe("work_not_approved");
  });

  it("takes it on the approved commit once main holds it, and records that commit", () => {
    const { room, itemId } = orphanedResult();
    expect(refusal(take(room, itemId, yuna, APPROVED, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({
      state: "done",
      result: { commit: APPROVED, branch: "main", verdict: null },
    });
    expect(room.ledger.forOwner.has(itemId)).toBe(true);
  });

  it("is refused while main does not hold the commit", () => {
    const { room, itemId } = orphanedResult();
    expect(refusal(take(room, itemId, yuna, APPROVED, false))).toBe("work_take_off_main");
    expect(room.record(itemId).state).toBe("open");
  });

  it("is refused on a commit no review approved, even on main", () => {
    const { room, itemId } = orphanedResult();
    expect(refusal(take(room, itemId, yuna, OTHER, true))).toBe("work_not_approved");
    expect(room.record(itemId).state).toBe("open");
  });

  it("never replaces a commit the result names", () => {
    const room = new Room();
    const root = room.owner(haru);
    const itemId = room.given(haru, juno, root);
    const review = room.review(juno, orin, itemId, itemId);
    expect(room.done(orin, review, OTHER, "approve").ok).toBe(true);
    expect(room.done(juno, itemId, OTHER).ok).toBe(true);
    expect(refusal(take(room, itemId, haru, APPROVED, true, false))).toBe(
      "work_take_has_no_verdict",
    );
    expect(refusal(take(room, itemId, haru, null, false, false))).toBe("ok");
    expect(room.record(itemId).result?.commit).toBe(OTHER);
  });

  it("is the rule of every holder, not of the delegate alone", () => {
    const room = new Room();
    const root = room.owner(haru);
    const itemId = room.given(haru, juno, root);
    const review = room.review(juno, orin, itemId, itemId);
    expect(room.done(orin, review, APPROVED, "approve").ok).toBe(true);
    expect(room.done(juno, itemId).ok).toBe(true);
    expect(refusal(take(room, itemId, haru, null, false, false))).toBe("work_not_approved");
    expect(refusal(take(room, itemId, haru, APPROVED, true, false))).toBe("ok");
    expect(room.ledger.forOwner.has(itemId)).toBe(false);
  });

  it("is not the delegate's to take for an agent outside the owner's hold", () => {
    const { room, itemId } = orphanedResult();
    expect(refusal(take(room, itemId, yuna, APPROVED, true, false))).toBe("work_not_yours");
  });
});

describe("the delegate hands work whose worker is gone to a live agent (ADR-0771)", () => {
  it("hands it on for the owner, where sending it back is refused", () => {
    const { room, itemId } = orphanedWork();
    const back = room.apply(returnWork(room.ledger, { itemId, by: yuna, ownerDelegate: true }));
    expect(refusal(back)).toBe("work_worker_gone");
    expect(refusal(hand(room, itemId, yuna, haru, true))).toBe("ok");
    expect(room.record(itemId)).toMatchObject({ with: haru, worker: haru, state: "open" });
    expect(room.ledger.forOwner.has(itemId)).toBe(true);
  });

  it("is refused to an agent that is not the delegate, as pli_3274dbe5 was", () => {
    const { room, itemId } = orphanedWork();
    expect(refusal(hand(room, itemId, yuna, haru))).toBe("work_not_yours");
    expect(refusal(hand(room, itemId, yuna, haru, false))).toBe("work_not_yours");
  });

  it("leaves what the owner stopped to the owner", () => {
    const room = new Room();
    const itemId = room.owner(juno);
    expect(room.stop(juno).ok).toBe(true);
    expect(room.record(itemId).stopped).not.toBeNull();
    expect(refusal(hand(room, itemId, yuna, haru, true))).not.toBe("ok");
    expect(room.record(itemId).worker).toEqual(juno);
  });

  it("acts only on what the owner holds", () => {
    const room = new Room();
    const itemId = room.owner(juno);
    expect(refusal(hand(room, itemId, yuna, haru, true))).toBe("work_not_yours");
  });
});
