import { describe, expect, it } from "vitest";

import {
  handedWaitEnded,
  handWait,
  heldLandedWaits,
  heldRunWaits,
  heldWait,
  nextWaitEnd,
  waitsRunOut,
} from "../src/work-record-waits.js";
import { at, haru, Room, yuna } from "./work-record-fixture.js";

const later = (minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();

const COMMIT = "a".repeat(40);

/** Yuna gives Haru work; Haru's call is taken, and at +1 minute it waits for COMMIT to land. */
function landed() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, haru, root);
  room.calls();
  const since = later(1);
  const until = later(1 + 24 * 60);
  const move = room.apply(
    handWait(room.ledger, {
      itemId: work,
      agent: haru,
      on: "landed",
      now: since,
      until,
      commit: COMMIT,
    }),
  );
  return { room, work, since, until, move };
}

describe("a wait for a commit to land on the default branch (ADR-0737)", () => {
  it("holds the record with its worker and its commit, and calls nobody", () => {
    const { room, work, since, until, move } = landed();
    expect(move.ok).toBe(true);
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "landed", commit: COMMIT, until });
    expect(heldLandedWaits(room.ledger)).toEqual([
      { itemId: work, agent: haru, since, until, commit: COMMIT },
    ]);
    expect(heldRunWaits(room.ledger)).toEqual([]);
    expect(nextWaitEnd(room.ledger)).toBe(until);
    room.end(haru, work);
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "landed" });
    expect(room.calls()).toEqual([]);
  });

  it("wakes the worker once when the commit landed, and keeps which commit it was", () => {
    const { room, work, since } = landed();
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit: null }));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "met", commit: COMMIT });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(heldLandedWaits(room.ledger)).toEqual([]);
  });

  it("times out at its deadline and wakes the worker once, with no step of rule 2", () => {
    const { room, work, until } = landed();
    expect(waitsRunOut(room.ledger, later(60))).toMatchObject({ ok: true, events: [] });
    room.apply(waitsRunOut(room.ledger, until));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "timeout", commit: COMMIT });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(nextWaitEnd(room.ledger)).toBeNull();
  });

  it("names one commit in full, and no other wait names one", () => {
    const { room, work } = landed();
    const input = { itemId: work, agent: haru, now: later(2), until: later(60) } as const;
    expect(() => handWait(room.ledger, { ...input, on: "landed" })).toThrow(RangeError);
    expect(() =>
      handWait(room.ledger, { ...input, on: "landed", commit: COMMIT.slice(0, 12) }),
    ).toThrow(RangeError);
    expect(() =>
      handWait(room.ledger, { ...input, on: "landed", commit: COMMIT.toUpperCase() }),
    ).toThrow(RangeError);
    expect(() => handWait(room.ledger, { ...input, on: "time", commit: COMMIT })).toThrow(
      RangeError,
    );
    expect(handWait(room.ledger, { ...input, on: "landed", commit: "b".repeat(64) })).toMatchObject(
      { ok: true },
    );
  });
});
