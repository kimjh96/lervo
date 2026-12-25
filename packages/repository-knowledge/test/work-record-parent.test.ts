import { describe, expect, it } from "vitest";

import { OWNER, type WorkState } from "../src/work-record.js";
import { RECORD_SHAPE } from "../src/work-ledger-kept.js";
import { derivedMap } from "../src/work-ledger-layers.js";
import { oneStepUp, partiesAbove, partiesWaitingAbove } from "../src/work-record-links.js";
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
      // pli_b62c4560: and the word under it that holds it.
      holding: [{ itemId: review, by: orin, holds: "problem", commit: A, with: null }],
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
    // Another agent is above in any of its conversations, not only the one that asked.
    const yunaElsewhere = agent("yuna", "wsp_elsewhere");
    expect(room.assign(haru, yunaElsewhere, work)).toMatchObject({ code: "work_upward" });
    const own = room.given(haru, yuna, null, "a question for Yuna's role");
    expect(room.record(own)).toMatchObject({ parentId: null, requester: haru, worker: yuna });
  });

  it("gives a step of the caller's own record to its own sub-conversation (pli_3ca9b3ba)", () => {
    const room = new Room();
    // Haru keeps a record for herself, then opens a sub-conversation for a step of it.
    const own = room.given(haru, haru, null, "Haru's own work");
    const sub = agent("haru", "wsp_sub");
    const step = self(room, sub, own, "a step of Haru's own work");
    expect(room.record(step)).toMatchObject({ parentId: own, requester: haru, worker: sub });
    // A step she keeps in this conversation goes under it too.
    const kept = self(room, haru, own, "a step Haru keeps here");
    expect(room.record(kept)).toMatchObject({ parentId: own, requester: haru, worker: haru });
    // The sub-conversation still gives nothing back to the conversation that asked it.
    const back = room.assignExact({
      by: sub,
      to: haru,
      parentId: step,
      title: "back to the asking conversation",
      doneWhen: "done",
      after: [],
      now: at,
    });
    expect(back).toMatchObject({ ok: false, code: "work_upward", itemId: step });
  });

  it("hands the caller's own record to its own sub-conversation, never back (pli_3ca9b3ba)", () => {
    const room = new Room();
    const own = room.given(haru, haru, null, "Haru's own work");
    const sub = agent("haru", "wsp_sub");
    expect(room.hand(haru, own, sub)).toMatchObject({ ok: true });
    expect(room.record(own)).toMatchObject({ requester: haru, worker: sub });
    // Another agent who asked stays above in any conversation.
    const asked = room.given(yuna, haru, null, "Yuna's work");
    const yunaElsewhere = agent("yuna", "wsp_elsewhere");
    expect(room.hand(haru, asked, yunaElsewhere)).toMatchObject({ code: "work_upward" });
  });

  it("lets who asked hand a record to its worker's other conversation, which is not above", () => {
    const room = new Room();
    const work = room.given(yuna, haru, null, "Yuna's work");
    const haruElsewhere = agent("haru", "wsp_elsewhere");
    // The record's own worker works it; only what is above the record is above.
    expect(room.hand(yuna, work, haruElsewhere)).toMatchObject({ ok: true });
    expect(room.record(work)).toMatchObject({ requester: yuna, worker: haruElsewhere });
  });

  it("moves work handed back under a closed record to the owner, not to its closer", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const parent = room.given(yuna, haru, root, "Yuna's work");
    room.done(haru, parent);
    // Haru gives out a follow-up after finishing, then Yuna takes the result and closes it.
    const follow = room.given(haru, haru, parent, "a follow-up");
    expect(room.done(yuna, parent, null, null, root)).toMatchObject({ ok: true });
    room.hand(haru, follow, orin);
    room.done(orin, follow);
    // Handing it again moves it up: Yuna waits for nothing under her closed record.
    expect(room.hand(haru, follow, juno)).toMatchObject({ ok: true });
    expect(room.record(follow)).toMatchObject({ state: "open", with: { kind: "owner" } });
  });

  /** Haru finished Yuna's record, then gave a follow-up of it to herself and handed it to Orin. */
  function followUp() {
    const room = new Room();
    const root = room.owner(yuna);
    const parent = room.given(yuna, haru, root, "Yuna's work");
    room.done(haru, parent);
    const follow = room.given(haru, haru, parent, "a follow-up");
    return { room, root, parent, follow };
  }

  it("asks again under a closed record of the owner, not of its closer (pli_3ca9b3ba)", () => {
    const { room, root, parent, follow } = followUp();
    expect(room.done(yuna, parent, null, null, root)).toMatchObject({ ok: true });
    room.hand(haru, follow, orin);
    expect(room.ask(orin, follow, haru)).toMatchObject({ ok: true });
    room.send(haru, follow);
    // Yuna took her result and waits for nothing under it: she is not asked by name,
    expect(room.ask(orin, follow, yuna)).toMatchObject({ code: "work_not_above" });
    // the CLI's one step up passes her,
    expect(oneStepUp(room.ledger, room.record(follow), haru)).toEqual(OWNER);
    // and asking again with nothing new goes past her to the owner.
    expect(room.ask(orin, follow, haru)).toMatchObject({ ok: true });
    expect(room.record(follow)).toMatchObject({ state: "open", with: OWNER });
  });

  it("asks one step up past a closed record when nobody is named (Orin's #1389 K2)", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root, "P");
    room.done(orin, work);
    expect(room.done(juno, work, null, null, root)).toMatchObject({ ok: true });
    const step = room.given(orin, orin, work, "a step under the closed P");
    // Juno took P's result and waits for nothing under it, so the question goes to the owner.
    expect(room.ask(orin, step)).toMatchObject({ ok: true });
    expect(room.record(step)).toMatchObject({ state: "open", with: OWNER, askedOf: [OWNER] });
    // Below an open record, the same default asks its requester.
    const open = room.given(yuna, haru, room.owner(yuna), "Yuna's work");
    const below = room.given(haru, orin, open, "a step");
    expect(room.ask(orin, below)).toMatchObject({ ok: true });
    expect(room.record(below)).toMatchObject({ with: haru, askedOf: [haru] });
  });

  it("stops the walk up at any closed record, done, set aside, or cancelled", () => {
    const { room, parent, follow } = followUp();
    room.hand(haru, follow, orin);
    const record = room.record(follow);
    expect(partiesWaitingAbove(room.ledger, record)).toEqual([haru, yuna, OWNER]);
    // Moves never leave open work under a dropped record; a ledger that holds one still stops.
    for (const state of ["done", "aside", "cancelled"] satisfies WorkState[]) {
      const records = derivedMap(
        new Map(room.ledger.records).set(parent, { ...room.record(parent), state }),
        RECORD_SHAPE,
      );
      const ledger = { ...room.ledger, records };
      expect(partiesWaitingAbove(ledger, record), state).toEqual([haru, OWNER]);
      expect(oneStepUp(ledger, record, haru), state).toEqual(OWNER);
      // Who may act on the record still reaches past it.
      expect(partiesAbove(ledger, record), state).toEqual([haru, yuna, OWNER]);
    }
  });

  it("moves work held by a removed conversation to the owner past a closed record", () => {
    const mira = agent("mira");
    const room = new Room();
    const top = room.given(mira, yuna, room.owner(mira), "Mira's work");
    const parent = room.given(yuna, haru, top, "Yuna's part");
    room.done(haru, parent);
    const follow = room.given(haru, haru, parent, "a follow-up");
    expect(room.ask(haru, follow, yuna)).toMatchObject({ ok: true });
    expect(room.done(yuna, parent, null, null, top)).toMatchObject({ ok: true });
    // Yuna's conversation goes while the follow-up waits for her answer.
    expect(room.gone(yuna, mira)).toMatchObject({ ok: true });
    // Mira waits for her own record, not for what is under Yuna's closed one.
    expect(room.record(follow)).toMatchObject({ state: "open", with: OWNER });
  });

  it("counts a worker above as above in any conversation, also when it asked for nothing", () => {
    const room = new Room();
    const parent = room.given(yuna, haru, room.owner(yuna), "Yuna's work");
    const child = room.given(haru, orin, parent, "a step");
    // Haru's conversation goes: Yuna takes over what Haru asked for, Haru still works the parent.
    room.gone(haru, yuna);
    expect(room.record(child)).toMatchObject({ requester: yuna, worker: orin });
    const haruElsewhere = agent("haru", "wsp_elsewhere");
    expect(room.hand(orin, child, haruElsewhere)).toMatchObject({ code: "work_upward" });
    const back = room.assignExact({
      by: orin,
      to: haruElsewhere,
      parentId: child,
      title: "to the worker above",
      doneWhen: "done",
      after: [],
      now: at,
    });
    expect(back).toMatchObject({ ok: false, code: "work_upward", itemId: child });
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
