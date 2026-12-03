import { describe, expect, it } from "vitest";

import { foldWorkLedger, OWNER } from "../src/work-record.js";
import { ownersWork } from "../src/work-record-owner.js";
import { at, haru, juno, Room, yuna } from "./work-record-fixture.js";

const later = new Date(Date.parse(at) + 11 * 60_000).toISOString();

function listed(room: Room, now = at) {
  return ownersWork(room.ledger, now).map(({ record, reason, code }) => [
    record.itemId,
    reason,
    code,
  ]);
}
function missed(room: Room, itemId: string, code: string, revision = room.record(itemId).revision) {
  room.ledger = foldWorkLedger(
    [{ type: "plan.work.undelivered", payload: { itemId, revision, code } }],
    room.ledger,
  );
}

describe("the owner's list (ADR-0700)", () => {
  it("has open work whose conversation is closed, as nobody can take it up there", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const closed = new Set([juno.workspaceId]);
    expect(
      ownersWork(room.ledger, at, closed).map(({ record, reason }) => [record.itemId, reason]),
    ).toEqual([
      [root, "conversation_closed"],
      [work, "conversation_closed"],
    ]);
    // Ended work is no longer anybody's.
    room.drop(yuna, work);
    room.done(yuna, root);
    expect(ownersWork(room.ledger, at, closed)).toEqual([]);
  });

  it("has the question, the stopped work, and nothing an agent is working on", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const asked = room.given(yuna, juno, root);
    const stopped = room.given(yuna, haru, root);
    expect(listed(room)).toEqual([]);
    room.ask(juno, asked, OWNER);
    room.stop(haru);
    expect(listed(room)).toEqual([
      [asked, "question", null],
      [stopped, "stopped", null],
    ]);
    room.drop(yuna, asked);
    room.drop(yuna, stopped);
    expect(listed(room)).toEqual([]);
  });

  it("has work that stopped at the top, and why", () => {
    const room = new Room();
    const root = room.owner(yuna);
    room.end(yuna, root);
    room.calls();
    room.end(yuna, root);
    expect(listed(room)).toEqual([[root, "stuck", null]]);
  });

  it("has a call that is not offered again, with its code, until a later change of the record", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    missed(room, work, "session_start_failed");
    expect(listed(room)).toEqual([]);
    missed(room, work, "session_start_failed");
    expect(listed(room)).toEqual([[work, "not_started", "session_start_failed"]]);
    room.stop(juno);
    expect(listed(room)).toEqual([[work, "stopped", null]]);
  });

  it("has a call of which nobody can tell whether it was written", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    missed(room, work, "unknown");
    expect(listed(room)).toEqual([[work, "not_started", "unknown"]]);
  });

  it("has work a usage limit with no reset time holds, and not one with a reset time", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.calls();
    room.end(juno, work, { ending: { kind: "limited", until: later } });
    expect(listed(room)).toEqual([]);
    const other = new Room();
    const first = other.owner(yuna);
    const limited = other.given(yuna, juno, first);
    other.calls();
    other.end(juno, limited, { ending: { kind: "limited", until: null } });
    expect(listed(other)).toEqual([[limited, "limited", null]]);
  });

  it("has a call nobody started for ten minutes although its agent is free", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    expect(listed(room, at)).toEqual([]);
    expect(listed(room, later)).toEqual([[work, "waiting", null]]);
    room.calls();
    expect(listed(room, later)).toEqual([]);
  });

  it("does not list a call that waits for the turn its agent is in", () => {
    const room = new Room();
    const root = room.owner(yuna);
    room.given(yuna, juno, root);
    room.calls();
    room.given(yuna, juno, root, "next");
    expect(listed(room, later)).toEqual([]);
  });
});
