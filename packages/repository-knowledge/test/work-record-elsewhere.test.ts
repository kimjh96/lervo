import { describe, expect, it } from "vitest";

import type { WorkMove } from "../src/work-record-draft.js";
import { workChangedElsewhere, type WorkReadFrom } from "../src/work-record-elsewhere.js";
import { dropWork } from "../src/work-record-drop.js";
import { ownerStopped } from "../src/work-record-owner-acts.js";
import { foldWorkLedger, type WorkAgent, type WorkLedger } from "../src/work-record.js";
import { agent, Room } from "./work-record-fixture.js";

/** pli_98646d07: which changes to an agent's records a session of that agent is told. */
const main = "wsp_main";
const yuna = agent("yuna", main);
const junoMain = agent("juno", main);
const junoSub = agent("juno", "wsp_sub");

/** Folds a move as the store writes it, stamped with the time its writer read the clock. */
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
const time = (n: number) =>
  new Date(Date.parse("2026-12-03T18:00:00.000Z") + n * 1000).toISOString();
const drop = (room: Room, by: WorkAgent, itemId: string, aside = false) =>
  dropWork(room.ledger, { itemId, by, aside });
const read = (ledger: WorkLedger): WorkReadFrom => ({ after: ledger.changes });

function told(ledger: WorkLedger, from: WorkReadFrom, turnItemId: string | null = null) {
  return workChangedElsewhere(ledger, { agent: junoSub, turnItemId, from }).map(
    ({ record, change }) => [record.itemId, change],
  );
}

describe("what changed of an agent's records elsewhere (pli_98646d07)", () => {
  it("tells a drop, a put-aside, and the owner's stop, by somebody else, since the session read", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const freeze = room.given(yuna, junoMain, root, "freeze");
    const aside = room.given(yuna, junoMain, root, "aside");
    const held = room.given(yuna, junoMain, root, "held");
    const from = read(room.ledger);
    expect(told(room.ledger, from)).toEqual([]);
    write(room, drop(room, yuna, freeze), time(1));
    write(room, drop(room, yuna, aside, true), time(2));
    write(room, ownerStopped(room.ledger, junoMain), time(3));
    expect(told(room.ledger, from)).toEqual([
      [freeze, "dropped"],
      [aside, "aside"],
      [held, "stopped"],
    ]);
    // What the session has read is not told again.
    expect(told(room.ledger, read(room.ledger))).toEqual([]);
  });

  it("tells nothing of the record the turn is for, nor of the session's own change", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const own = room.given(yuna, junoSub, root, "own");
    const mine = room.given(junoSub, junoSub, null, "mine");
    const from = read(room.ledger);
    write(room, drop(room, yuna, own), time(1));
    write(room, drop(room, junoSub, mine), time(2));
    expect(told(room.ledger, from, own)).toEqual([]);
  });

  // pli_9659098b (Bora on #1167): since pli_77e9d35f the agent may give the result of its work from
  // another of its sessions; the session that holds the work hears it, and nobody else's does.
  it("tells the session that holds the work that another session of its agent gave the result", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const held = room.given(yuna, junoSub, root, "held");
    const theirs = room.given(yuna, junoMain, root, "theirs");
    const from = read(room.ledger);
    room.done(junoMain, held, "a".repeat(40));
    room.done(junoMain, theirs, "b".repeat(40));
    expect(told(room.ledger, from)).toEqual([[held, "finished"]]);
  });

  // Bora, #1075: a drop whose writer read the clock first but was stored after the session read.
  it("tells a change stored after the session read, whatever time its writer stamped", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const other = room.given(yuna, junoMain, root, "other");
    const freeze = room.given(yuna, junoMain, root, "freeze");
    write(room, drop(room, yuna, other), time(2));
    const from = read(room.ledger);
    write(room, drop(room, yuna, freeze), time(1));
    expect(told(room.ledger, from)).toEqual([[freeze, "dropped"]]);
  });

  it("tells a session that never read what changed after it was launched", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const before = room.given(yuna, junoMain, root, "before");
    const after = room.given(yuna, junoMain, root, "after");
    write(room, drop(room, yuna, before), time(1));
    write(room, drop(room, yuna, after), time(3));
    expect(told(room.ledger, { since: time(2) })).toEqual([[after, "dropped"]]);
  });
});
