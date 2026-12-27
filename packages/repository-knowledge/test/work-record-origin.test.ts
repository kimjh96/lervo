import { describe, expect, it } from "vitest";

import type { WorkRecord } from "../src/work-record.js";
import { originUnknown } from "../src/work-record-origin.js";
import { ownerWrote } from "../src/work-record-owner-acts.js";

import { at, juno, orin, Room, yuna } from "./work-record-fixture.js";

/** ADR-0882, ADR-0993: the owner's message a record comes from, as its giver names it. */
describe("the owner's message a work record comes from", () => {
  it("is unknown only where work an agent gave names none", () => {
    const by = (kind: string, origin?: string) =>
      ({ requester: { kind }, ...(origin === undefined ? {} : { origin }) }) as WorkRecord;
    expect(originUnknown(by("agent"))).toBe(true);
    expect(originUnknown(by("agent", "pli_1"))).toBe(false);
    expect(originUnknown(by("owner"))).toBe(false);
    expect(originUnknown(by("lervo"))).toBe(false);
    expect(originUnknown({ ...by("agent"), question: true })).toBe(false);
  });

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

  // ADR-0993: a parent's message, or the turn's, may be another one than the work comes from.
  it("is the one the giver names, and stays through a hand-over", () => {
    const room = new Room();
    const older = room.owner(yuna);
    const owner = room.owner(juno);
    const given = work(room, { by: yuna, to: juno, parentId: older, origin: owner });
    expect(room.record(given).origin).toBe(owner);
    expect(room.hand(juno, given, orin).ok).toBe(true);
    expect(room.record(given)).toMatchObject({ with: orin, origin: owner });
  });

  it("is never copied from a parent, a reviewed record, or a record it waits for", () => {
    const room = new Room();
    const owner = room.owner(yuna);
    const named = work(room, { by: yuna, to: juno, parentId: owner, origin: owner });
    for (const near of [{ parentId: named }, { reviews: named }, { after: [named] }]) {
      const given = work(room, { by: juno, to: orin, title: JSON.stringify(near), ...near });
      expect(room.record(given).origin, JSON.stringify(near)).toBeUndefined();
    }
  });

  it("refuses the same work again under another message, and passes on the same one", () => {
    const room = new Room();
    const [first, second] = [room.owner(yuna), room.owner(juno)];
    const request = { ...plain, by: yuna, to: orin };
    const open = work(room, { by: yuna, to: orin, origin: first });
    expect(room.assignExact({ ...request, origin: first })).toMatchObject({
      ok: true,
      itemId: open,
      events: [],
    });
    for (const origin of [second, null])
      expect(room.assignExact({ ...request, origin })).toMatchObject({
        ok: false,
        code: "work_open_other_origin",
        itemId: open,
        involves: [open],
      });
    expect(room.record(open).origin).toBe(first);
  });
});

const plain = {
  parentId: null,
  title: "work",
  doneWhen: "it is finished",
  after: [],
  now: at,
} as const;

/** Work given with these fields, by its item ID. */
function work(
  room: Room,
  fields: Partial<Parameters<Room["assignExact"]>[0]> &
    Pick<Parameters<Room["assignExact"]>[0], "by" | "to">,
): string {
  const move = room.assignExact({ ...plain, ...fields });
  if (!move.ok) throw new Error(move.code);
  return move.itemId!;
}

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
