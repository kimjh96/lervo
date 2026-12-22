import { describe, expect, it } from "vitest";

import { ownerWrote } from "../src/work-record-owner-acts.js";

import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/** ADR-0882: the owner's message a record comes from goes on with every step and hand-over. */
describe("the owner's message a work record comes from", () => {
  it("names the owner's latest message on the owner's record", () => {
    const room = new Room();
    const first = room.owner(yuna);
    expect(room.record(first).origin).toBe(first);
    const second = room.newId();
    room.apply(
      // The owner writes again while the first record is open: it is that record again.
      ownerWroteAgain(room, second),
    );
    expect(room.record(first).origin).toBe(second);
  });

  it("names a message recorded after the owner stopped the agent on the record it joins", () => {
    const room = new Room();
    const first = room.owner(yuna);
    const late = room.newId();
    room.apply(ownerWroteAgain(room, late, "stop"));
    expect(room.record(first).origin).toBe(late);
  });

  it("goes on from the turn's record, through a hand-over and a step", () => {
    const room = new Room();
    const owner = room.owner(yuna);
    const given = room.assignExact({
      by: yuna,
      to: juno,
      parentId: null,
      turnItemId: owner,
      title: "work",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!given.ok) throw new Error(given.code);
    expect(room.record(given.itemId!).origin).toBe(owner);
    expect(room.hand(juno, given.itemId!, orin).ok).toBe(true);
    expect(room.record(given.itemId!)).toMatchObject({ with: orin, origin: owner });
    const step = room.assignExact({
      by: orin,
      to: haru,
      parentId: given.itemId!,
      turnItemId: null,
      title: "step",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!step.ok) throw new Error(step.code);
    expect(room.record(step.itemId!).origin).toBe(owner);
  });

  it("takes the parent's message before the turn's", () => {
    const room = new Room();
    const toYuna = room.owner(yuna);
    const toJuno = room.owner(juno);
    const parent = room.assignExact({
      by: yuna,
      to: juno,
      parentId: null,
      turnItemId: toYuna,
      title: "parent",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!parent.ok) throw new Error(parent.code);
    const step = room.assignExact({
      by: juno,
      to: orin,
      parentId: parent.itemId!,
      turnItemId: toJuno,
      title: "step",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!step.ok) throw new Error(step.code);
    expect(room.record(step.itemId!).origin).toBe(toYuna);
  });

  it("names none where neither the turn's record nor a parent comes from the owner", () => {
    const room = new Room();
    const plain = room.assignExact({
      by: yuna,
      to: juno,
      parentId: null,
      turnItemId: null,
      title: "work",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!plain.ok) throw new Error(plain.code);
    expect(room.record(plain.itemId!).origin).toBeUndefined();
    const fromPlain = room.assignExact({
      by: juno,
      to: orin,
      parentId: null,
      turnItemId: plain.itemId!,
      title: "work",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!fromPlain.ok) throw new Error(fromPlain.code);
    expect(room.record(fromPlain.itemId!).origin).toBeUndefined();
  });
});

function ownerWroteAgain(room: Room, itemId: string, later?: "stop") {
  return ownerWrote(room.ledger, {
    agent: yuna,
    itemId,
    title: "Owner message",
    startsTurn: true,
    now: at,
    ...(later === undefined ? {} : { later }),
  });
}
