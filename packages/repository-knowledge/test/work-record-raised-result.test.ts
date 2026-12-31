import { describe, expect, it } from "vitest";

import { ownersWork } from "../src/work-record-owner.js";
import { bringsNewResult } from "../src/work-record-told.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { agent, at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_bd589fe0: rule 2 sends work up when its worker stopped twice, and its worker may finish it
 * all the same. Replays pli_b5b512e1: Remi's own record went up to the owner at 20:00:01Z on
 * 2026-12-30, and it closed only ten minutes after an agent gave it back by hand, five hours later.
 */
const MERGE = "a".repeat(40);
const junoElsewhere = agent("juno", "wsp_other");

const ownerList = (room: Room) => ownersWork(room.ledger, at).map(({ record }) => record.itemId);

/** The worker's turn ends twice with nothing, so rule 2 sends its record one step up. */
function stops(room: Room, worker: WorkAgent, itemId: string): void {
  for (let turn = 0; turn < 2; turn += 1) {
    room.calls();
    room.end(worker, itemId);
  }
}

/** Work `requester` gave Juno, which went up after two turns that brought nothing. */
function raised(requester: WorkAgent) {
  const room = new Room();
  const work = room.given(requester, juno, null, "Look at the lock");
  stops(room, juno, work);
  return { room, work };
}

describe("the worker gives the result of work that went up (pli_bd589fe0)", () => {
  it("closes its own work that went up to the owner, from any of its conversations", () => {
    for (const by of [juno, junoElsewhere]) {
      const { room, work } = raised(juno);
      expect(room.record(work)).toMatchObject({ with: OWNER, question: false, result: null });
      expect(ownerList(room)).toEqual([work]);
      expect(room.done(by, work, MERGE, null, null)).toMatchObject({ ok: true });
      expect(room.record(work)).toMatchObject({
        state: "done",
        worker: juno,
        result: { commit: MERGE },
      });
      expect(ownerList(room)).toEqual([]);
    }
  });

  it("brings the result to the agent that asked, and calls it once", () => {
    const { room, work } = raised(yuna);
    expect(room.record(work)).toMatchObject({ with: yuna, result: null });
    expect(room.calls()).toEqual([`yuna:${work}`]);
    expect(room.done(juno, work, MERGE, null, null)).toMatchObject({ ok: true });
    expect(room.record(work)).toMatchObject({
      state: "open",
      with: yuna,
      result: { commit: MERGE },
    });
    expect(room.calls()).toEqual([`yuna:${work}`]);
    expect(room.calls()).toEqual([]);
  });

  it("stays with the agent that decides when its turn ends without being told the result", () => {
    const { room, work } = raised(yuna);
    room.calls();
    expect(bringsNewResult(room.ledger, work)).toBe(false);
    expect(room.done(juno, work, MERGE, null, null).ok).toBe(true);
    expect(bringsNewResult(room.ledger, work)).toBe(true);
    room.end(yuna, work);
    expect(room.record(work)).toMatchObject({ with: yuna, result: { commit: MERGE } });
    expect(ownerList(room)).toEqual([]);
    expect(room.calls()).toEqual([`yuna:${work}`]);
  });

  // pli_7c7f2b7e: the turn is told the result at a tool call, as a call would show it.
  it("is taken by the turn of the agent that decides when it was told the result and leaves it", () => {
    const { room, work } = raised(yuna);
    room.calls();
    expect(room.done(juno, work, MERGE, null, null).ok).toBe(true);
    const { revision } = room.record(work);
    room.end(yuna, work, { told: [{ itemId: work, revision, shown: [], toldAt: at }] });
    expect(room.record(work)).toMatchObject({ state: "done", result: { commit: MERGE } });
    expect(ownerList(room)).toEqual([]);
    expect(room.calls()).toEqual([]);
  });

  it("starts the work that waited for it", () => {
    const { room, work } = raised(juno);
    const next = room.assign(haru, haru, null, "After the lock", [work]);
    expect(room.calls()).not.toContain(`haru:${next.itemId}`);
    expect(room.done(juno, work, MERGE, null, null).ok).toBe(true);
    expect(room.calls()).toEqual([`haru:${next.itemId}`]);
  });

  it("takes a review's verdict, and still needs one", () => {
    const room = new Room();
    const root = room.given(yuna, yuna, null, "Lead the fix");
    const work = room.given(yuna, haru, root, "Fix the lock");
    room.calls();
    expect(room.done(haru, work, MERGE).ok).toBe(true);
    const review = room.review(yuna, juno, root, work);
    stops(room, juno, review);
    expect(room.record(review)).toMatchObject({ with: yuna, result: null });
    expect(room.done(juno, review, null, null, null)).toMatchObject({
      code: "work_verdict_needed",
    });
    expect(room.done(juno, review, MERGE, "approve", null)).toMatchObject({ ok: true });
    expect(room.record(review)).toMatchObject({ result: { verdict: "approve" } });
  });

  it("still waits for open work under it", () => {
    const { room, work } = raised(juno);
    const step = room.given(juno, haru, work, "A step");
    expect(room.record(step).parentId).toBe(work);
    expect(room.done(juno, work, MERGE, null, null)).toMatchObject({
      code: "work_waits",
      involves: [step],
    });
  });

  it("refuses every other agent", () => {
    const { room, work } = raised(juno);
    for (const by of [haru, orin, agent("haru", juno.workspaceId)])
      expect(room.done(by, work, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
    expect(ownerList(room)).toEqual([work]);
  });

  it("refuses the worker once somebody else does the work", () => {
    const { room, work } = raised(yuna);
    expect(room.hand(yuna, work, haru).ok).toBe(true);
    expect(room.done(juno, work, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
  });

  it("refuses the worker while its question waits for an agent, and after its result", () => {
    const room = new Room();
    const asked = room.given(yuna, juno, null, "Asked");
    expect(room.ask(juno, asked, yuna).ok).toBe(true);
    expect(room.done(juno, asked, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
    const given = room.given(yuna, juno, null, "Given");
    expect(room.done(juno, given, MERGE, null, null).ok).toBe(true);
    expect(room.done(juno, given, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
  });

  it("leaves work the owner stopped to the owner's word", () => {
    const room = new Room();
    const work = room.given(juno, juno, null, "Held");
    room.stop(juno);
    expect(room.record(work)).toMatchObject({ with: OWNER, stopped: juno });
    expect(room.done(junoElsewhere, work, MERGE, null, null)).toMatchObject({
      code: "work_not_yours",
    });
    expect(room.record(work).state).toBe("open");
  });
});
