import { describe, expect, it } from "vitest";

import type { WorkMove } from "../src/work-record-draft.js";
import { workChangedElsewhere, workSeenOf, type WorkSeen } from "../src/work-record-elsewhere.js";
import { dropWork } from "../src/work-record-moves.js";
import { ownerStopped } from "../src/work-record-turns.js";
import { foldWorkLedger, type WorkAgent, type WorkLedger } from "../src/work-record.js";
import { agent, Room } from "./work-record-fixture.js";

/** pli_98646d07: which changes to an agent's records a session of that agent is told. */
const main = "wsp_main";
const yuna = agent("yuna", main);
const junoMain = agent("juno", main);
const junoSub = agent("juno", "wsp_sub");

/** Folds a move as the store writes it, at the given time. */
function write(room: Room, move: WorkMove, at: string): void {
  if (!move.ok) throw new Error(move.code);
  room.ledger = foldWorkLedger(
    move.events.map((event) =>
      event.type === "plan.work.changed"
        ? { ...event, payload: { ...event.payload, occurredAt: at } }
        : event,
    ),
    room.ledger,
  );
}
const second = (n: number) => new Date(Date.parse("2026-12-03T18:00:00.000Z") + n * 1000);
const time = (n: number) => second(n).toISOString();
const drop = (room: Room, by: WorkAgent, itemId: string, aside = false) =>
  dropWork(room.ledger, { itemId, by, aside });

function told(ledger: WorkLedger, seen: WorkSeen, turnItemId: string | null = null) {
  return workChangedElsewhere(ledger, { agent: junoSub, turnItemId, seen }).map(
    ({ record, change }) => [record.itemId, change],
  );
}

describe("what changed of an agent's records elsewhere (pli_98646d07)", () => {
  it("tells a drop, a put-aside, and the owner's stop, by somebody else, since the session looked", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const freeze = room.given(yuna, junoMain, root, "freeze");
    const aside = room.given(yuna, junoMain, root, "aside");
    const held = room.given(yuna, junoMain, root, "held");
    const seen = workSeenOf(room.ledger)!;
    expect(told(room.ledger, seen)).toEqual([]);
    write(room, drop(room, yuna, freeze), time(1));
    write(room, drop(room, yuna, aside, true), time(2));
    write(room, ownerStopped(room.ledger, junoMain), time(3));
    expect(told(room.ledger, seen)).toEqual([
      [freeze, "dropped"],
      [aside, "aside"],
      [held, "stopped"],
    ]);
    // What the session has seen is not told again.
    expect(told(room.ledger, workSeenOf(room.ledger)!)).toEqual([]);
  });

  it("tells nothing of the record the turn is for, nor of the session's own change", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const own = room.given(yuna, junoSub, root, "own");
    const mine = room.given(junoSub, junoSub, null, "mine");
    const seen = workSeenOf(room.ledger)!;
    write(room, drop(room, yuna, own), time(1));
    write(room, drop(room, junoSub, mine), time(2));
    expect(told(room.ledger, seen, own)).toEqual([]);
  });

  it("does not repeat a change written in the same instant it last looked, nor miss one", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const first = room.given(yuna, junoMain, root, "first");
    const other = room.given(yuna, junoMain, root, "other");
    write(room, drop(room, yuna, first), time(1));
    // The session looked right after the first drop; the second is written in that same instant.
    const seen = workSeenOf(room.ledger)!;
    expect(seen).toEqual({ at: time(1), keys: [`${first}@2`] });
    write(room, drop(room, yuna, other), time(1));
    expect(told(room.ledger, seen)).toEqual([[other, "dropped"]]);
    expect(told(room.ledger, workSeenOf(room.ledger)!)).toEqual([]);
  });
});
