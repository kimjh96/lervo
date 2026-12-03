import { describe, expect, it } from "vitest";

import type { WorkAgent } from "../src/work-record.js";
import {
  backgroundWorkEnded,
  heldWait,
  MAXIMUM_WAIT_MINUTES,
  MAXIMUM_WAITS,
  nextWaitEnd,
  waitForBackground,
  waitsRunOut,
} from "../src/work-record-waits.js";
import { at, haru, juno, Room, yuna } from "./work-record-fixture.js";

const later = (minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();

/** The turn of `agent` on `itemId` ends at `since` while what it started still runs. */
function heldAt(room: Room, agent: WorkAgent, itemId: string, since: string): string {
  room.apply({
    ok: true,
    itemId,
    events: waitForBackground(room.ledger, { itemId, agent, now: since }),
  });
  return since;
}

/** Yuna gives Haru work; Haru's call is taken, and its turn ends at +1 minute with a watch running. */
function waiting() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, haru, root);
  room.calls();
  const since = heldAt(room, haru, work, later(1));
  return { room, root, work, since };
}

describe("a turn that ends while what it started still runs (pli_cd30d7e1)", () => {
  it("waits with its worker, calls nobody, and needs nothing from the agent", () => {
    const { room, work } = waiting();
    expect(heldWait(room.ledger, work)).toMatchObject({ agent: haru, until: later(61) });
    expect(nextWaitEnd(room.ledger)).toBe(later(1 + MAXIMUM_WAIT_MINUTES));
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([]);
  });

  it("wakes the worker once when that work ends, without counting it as stopped", () => {
    const { room, work, since } = waiting();
    room.end(haru, work, { heldSince: since });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "watch" });
    // The same end judged again changes nothing.
    room.end(haru, work, { heldSince: since });
    expect(room.calls()).toEqual([]);
  });

  it("follows rule 2 once the deadline passes: once more, then one step up", () => {
    const { room, work, since } = waiting();
    expect(room.apply(waitsRunOut(room.ledger, later(60))).ok).toBe(true);
    expect(room.calls()).toEqual([]);
    room.apply(waitsRunOut(room.ledger, later(61)));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "timeout" });
    expect(nextWaitEnd(room.ledger)).toBeNull();
    expect(room.calls()).toEqual([`haru:${work}`]);
    // The watch ending after the deadline judged its end already changes nothing.
    room.end(haru, work, { heldSince: since });
    expect(room.record(work)).toMatchObject({ with: haru, again: true });
    // The turn it got once more brings nothing, so the record climbs to Yuna.
    room.end(haru, work);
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
    heldAt(room, haru, work, later(1));
    room.apply(waitsRunOut(room.ledger, later(61)));
    const record = room.record(work);
    expect(record).toMatchObject({ with: yuna });
    expect(room.ledger.waits.get(work)).toMatchObject({
      ended: "timeout",
      endedAt: record.revision,
    });
  });

  it("is ended by a later turn's end, which rule 2 then judges as before", () => {
    const { room, work } = waiting();
    room.end(haru, work);
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "turn" });
    expect(room.record(work)).toMatchObject({ with: haru, again: true });
  });

  it("ends without a call when the work ends while a turn for that record already runs", () => {
    const { room, work } = waiting();
    room.apply(backgroundWorkEnded(room.ledger, haru, work));
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.calls()).toEqual([]);
  });

  it("wakes every other record that waited when the work ends (Bora, #1057)", () => {
    const { room, work } = waiting();
    // The owner's message gave Haru a turn of its own on another record meanwhile.
    const message = room.owner(haru);
    room.calls();
    room.apply(backgroundWorkEnded(room.ledger, haru, message));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "watch" });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("ends for good when the record leaves the worker, so a send-back or an answer finds none", () => {
    const sentBack = waiting();
    sentBack.room.done(haru, sentBack.work);
    sentBack.room.send(yuna, sentBack.work);
    expect(sentBack.room.record(sentBack.work)).toMatchObject({ with: haru });
    expect(heldWait(sentBack.room.ledger, sentBack.work)).toBeNull();
    expect(sentBack.room.ledger.waits.get(sentBack.work)).toMatchObject({ ended: "left" });
    expect(sentBack.room.calls()).toEqual([`haru:${sentBack.work}`]);
    expect(waitsRunOut(sentBack.room.ledger, later(90))).toMatchObject({ ok: true, events: [] });
    const answered = waiting();
    answered.room.ask(haru, answered.work, yuna);
    answered.room.calls();
    answered.room.send(yuna, answered.work);
    expect(heldWait(answered.room.ledger, answered.work)).toBeNull();
    expect(nextWaitEnd(answered.room.ledger)).toBeNull();
  });

  it("ends when a later call on the record reaches the worker", () => {
    const { room, work } = waiting();
    const record = room.record(work);
    room.deliver({ itemId: work, revision: record.revision + 1, agent: haru });
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "called" });
  });

  it("says nothing of the wait in a call it did not make", () => {
    // A result from below is still to be delivered when the deadline passes.
    const { room, work } = waiting();
    const below = room.given(haru, juno, work);
    room.done(juno, below);
    room.apply(waitsRunOut(room.ledger, later(61)));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "timeout", endedAt: null });
  });

  it("waits a bounded number of times, and only on its worker's own move", () => {
    const { room, work, since } = waiting();
    let last = since;
    for (let n = 2; n <= MAXIMUM_WAITS; n += 1) {
      room.end(haru, work, { heldSince: last });
      room.calls();
      last = heldAt(room, haru, work, later(n));
      expect(heldWait(room.ledger, work)).toMatchObject({ count: n });
    }
    room.end(haru, work, { heldSince: last });
    room.calls();
    expect(waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(9) })).toEqual(
      [],
    );
    expect(waitForBackground(room.ledger, { itemId: work, agent: juno, now: later(9) })).toEqual(
      [],
    );
    room.done(haru, work);
    expect(waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(9) })).toEqual(
      [],
    );
  });
});
