import { describe, expect, it } from "vitest";

import {
  heldWait,
  MAXIMUM_WAIT_MINUTES,
  MAXIMUM_WAITS,
  nextWaitEnd,
  waitForChecks,
  waitsRunOut,
  watchEndedInTurn,
} from "../src/work-record-waits.js";
import { at, haru, juno, Room, yuna } from "./work-record-fixture.js";

const later = (minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();

/** Yuna gives Haru work; Haru's call is taken, and it waits on PR 12 from `since`. */
function waiting(since = later(1)) {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, haru, root);
  room.calls();
  const move = room.apply(
    waitForChecks(room.ledger, {
      itemId: work,
      by: haru,
      pullRequest: 12,
      minutes: 30,
      now: since,
    }),
  );
  expect(move.ok).toBe(true);
  return { room, root, work };
}

describe("a worker that waits on its own pull request's checks (pli_7a000996)", () => {
  it("keeps the record with its worker when the turn ends, and calls nobody", () => {
    const { room, work } = waiting();
    room.end(haru, work, { changedFiles: true, startedAt: at });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([]);
    // Ending again with nothing new, as a held end judged late does, still sends nothing up.
    room.end(haru, work, { startedAt: at });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([]);
    expect(heldWait(room.ledger, work)).toMatchObject({ pullRequest: 12, until: later(31) });
  });

  it("wakes the worker when the watch ends, without counting it as stopped", () => {
    const { room, work } = waiting();
    room.end(haru, work, { startedAt: at, watchEnded: true });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "watch" });
  });

  it("follows rule 2 once the deadline passes: once more, then one step up", () => {
    const { room, work } = waiting();
    room.end(haru, work, { startedAt: at });
    expect(nextWaitEnd(room.ledger)).toBe(later(31));
    expect(room.apply(waitsRunOut(room.ledger, later(30))).ok).toBe(true);
    expect(room.calls()).toEqual([]);
    room.apply(waitsRunOut(room.ledger, later(31)));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "timeout" });
    expect(nextWaitEnd(room.ledger)).toBeNull();
    expect(room.calls()).toEqual([`haru:${work}`]);
    // The turn it got once more brings nothing, so the record climbs to Yuna.
    room.end(haru, work, { startedAt: later(32) });
    expect(room.record(work)).toMatchObject({ with: yuna });
    expect(room.calls()).toEqual([`yuna:${work}`]);
  });

  it("says the wait ran out when the deadline sends the record up", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.calls();
    room.end(haru, work);
    expect(room.record(work)).toMatchObject({ again: true });
    room.calls();
    const move = waitForChecks(room.ledger, {
      itemId: work,
      by: haru,
      pullRequest: 12,
      minutes: 30,
      now: later(1),
    });
    room.apply(move);
    room.end(haru, work, { startedAt: at });
    room.apply(waitsRunOut(room.ledger, later(40)));
    const record = room.record(work);
    expect(record).toMatchObject({ with: yuna });
    expect(room.ledger.waits.get(work)).toMatchObject({
      ended: "timeout",
      endedAt: record.revision,
    });
  });

  it("is ended by a later turn, which rule 2 then judges as before", () => {
    const { room, work } = waiting();
    room.end(haru, work, { startedAt: later(5) });
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "turn" });
    expect(room.record(work)).toMatchObject({ with: haru, again: true });
  });

  it("ends without a call when the watch ends while a later turn already runs", () => {
    const { room, work } = waiting();
    room.apply(watchEndedInTurn(room.ledger, haru));
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.calls()).toEqual([]);
  });

  it("holds one wait per record, a bounded number of times, for a bounded time", () => {
    const { room, work } = waiting();
    const again = (now: string, minutes = 30) =>
      room.apply(
        waitForChecks(room.ledger, { itemId: work, by: haru, pullRequest: 13, minutes, now }),
      );
    // A second wait replaces the first: one holds.
    expect(again(later(2), 10_000).ok).toBe(true);
    expect(heldWait(room.ledger, work)).toMatchObject({
      pullRequest: 13,
      until: later(2 + MAXIMUM_WAIT_MINUTES),
    });
    for (let n = 2; n < MAXIMUM_WAITS; n += 1) expect(again(later(2 + n)).ok).toBe(true);
    expect(again(later(9))).toMatchObject({ ok: false, code: "work_waits_spent" });
  });

  it("ends for good when the record leaves the worker, so a send-back or an answer finds none", () => {
    const sentBack = waiting();
    sentBack.room.end(haru, sentBack.work, { startedAt: at });
    sentBack.room.done(haru, sentBack.work);
    sentBack.room.send(yuna, sentBack.work);
    expect(sentBack.room.record(sentBack.work)).toMatchObject({ with: haru });
    expect(heldWait(sentBack.room.ledger, sentBack.work)).toBeNull();
    expect(sentBack.room.ledger.waits.get(sentBack.work)).toMatchObject({ ended: "left" });
    // Its old deadline changes nothing, and calls nobody a second time.
    expect(sentBack.room.calls()).toEqual([`haru:${sentBack.work}`]);
    expect(waitsRunOut(sentBack.room.ledger, later(40))).toMatchObject({ ok: true, events: [] });
    const answered = waiting();
    answered.room.ask(haru, answered.work, yuna);
    answered.room.calls();
    answered.room.send(yuna, answered.work);
    expect(heldWait(answered.room.ledger, answered.work)).toBeNull();
    expect(nextWaitEnd(answered.room.ledger)).toBeNull();
  });

  it("ends when a later call on the record reaches the worker", () => {
    const { room, work } = waiting();
    room.end(haru, work, { startedAt: at });
    const record = room.record(work);
    room.deliver({ itemId: work, revision: record.revision + 1, agent: haru });
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "called" });
  });

  it("says nothing of the wait in a call it did not make", () => {
    // A result from below is still to be delivered when the deadline passes.
    const { room, work } = waiting();
    room.end(haru, work, { startedAt: at });
    const done = room.given(haru, juno, work);
    room.done(juno, done);
    room.apply(waitsRunOut(room.ledger, later(31)));
    expect(room.ledger.waits.get(work)).toMatchObject({
      ended: "timeout",
      endedAt: null,
    });
  });

  it("is only for the worker whose move the record is", () => {
    const { room, work } = waiting();
    const by = (agent: typeof juno, itemId = work) =>
      waitForChecks(room.ledger, { itemId, by: agent, pullRequest: 1, minutes: 5, now: at });
    expect(by(juno)).toMatchObject({ ok: false, code: "work_not_yours" });
    room.done(haru, work);
    expect(by(haru)).toMatchObject({ ok: false, code: "work_not_yours" });
    expect(heldWait(room.ledger, work)).toBeNull();
  });
});
