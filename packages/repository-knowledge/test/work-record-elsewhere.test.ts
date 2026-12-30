import { describe, expect, it } from "vitest";

import type { WorkMove } from "../src/work-record-draft.js";
import { workChangedElsewhere, type WorkReadFrom } from "../src/work-record-elsewhere.js";
import { dropWork } from "../src/work-record-drop.js";
import { handWork } from "../src/work-record-moves.js";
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

  // pli_5e788ca3: Bora went on with a review that had been handed to Orin, and it ran twice.
  it("tells the earlier worker of a hand-over, also after the new worker changed the record", () => {
    const eren = agent("eren", main);
    const room = new Room();
    const root = room.owner(yuna);
    const review = room.given(yuna, junoMain, root, "review");
    const from = read(room.ledger);
    const hand = (by: WorkAgent, to: WorkAgent) =>
      handWork(room.ledger, { itemId: review, by, to, changedFiles: true });
    const changes = () =>
      workChangedElsewhere(room.ledger, { agent: junoSub, turnItemId: null, from });
    write(room, hand(yuna, eren), time(1));
    expect(changes()).toMatchObject([
      { change: "handed", by: yuna, record: { worker: eren, itemId: review } },
    ]);
    // Told once, and read by time as by place.
    expect(told(room.ledger, read(room.ledger))).toEqual([]);
    expect(told(room.ledger, { since: time(0) })).toEqual([[review, "handed"]]);
    expect(told(room.ledger, { since: time(1) })).toEqual([]);
    const afterHand = read(room.ledger);
    room.done(eren, review, "a".repeat(40));
    expect(changes()).toMatchObject([{ change: "handed", by: yuna }]);
    // The new worker's own result is no hand-over: a session told of that one hears nothing.
    expect(told(room.ledger, afterHand)).toEqual([]);
  });

  it("tells no hand-over the agent made itself, nor one whose work came back to it", () => {
    const eren = agent("eren", main);
    const room = new Room();
    const root = room.owner(yuna);
    const mine = room.given(yuna, junoSub, root, "mine");
    const back = room.given(yuna, junoSub, root, "back");
    const from = read(room.ledger);
    const hand = (itemId: string, by: WorkAgent, to: WorkAgent) =>
      handWork(room.ledger, { itemId, by, to, changedFiles: true });
    write(room, hand(mine, junoSub, eren), time(1));
    write(room, hand(back, yuna, eren), time(2));
    write(room, hand(back, yuna, junoSub), time(3));
    expect(told(room.ledger, from)).toEqual([]);
    expect(room.ledger.handedFrom.get(back)?.map(({ party }) => party)).toEqual([junoSub, eren]);
  });

  it("tells the work handed on, not the result below it that goes along", () => {
    const eren = agent("eren", main);
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, junoSub, root, "work");
    const below = room.given(junoSub, agent("mira", main), work, "below");
    const from = read(room.ledger);
    const hand = { itemId: work, by: yuna, to: eren, changedFiles: true };
    write(room, handWork(room.ledger, hand), time(1));
    expect(room.ledger.records.get(below)?.requester).toEqual(eren);
    expect(told(room.ledger, from)).toEqual([[work, "handed"]]);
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
