import { describe, expect, it } from "vitest";

import { foldWorkLedger, OWNER, sameParty } from "../src/work-record.js";
import { ownersWork } from "../src/work-record-owner.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const later = new Date(Date.parse(at) + 11 * 60_000).toISOString();
const nextDay = new Date(Date.parse(at) + 24 * 3_600_000 + 60_000).toISOString();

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

  it("lets an agent above take a result the owner holds, and nobody else (pli_dbac1f34)", () => {
    // Yuna could send these results back for the owner but not take them, so eight landed results
    // waited for the owner to close them.
    const room = new Room();
    const root = room.owner(yuna);
    const lead = room.given(yuna, haru, root);
    const work = room.given(haru, juno, lead);
    const commit = "a".repeat(40);
    // Juno gives the same commit each time, and each holder sends it back until rule 2 reaches the
    // owner.
    for (let round = 0; round < 8; round += 1) {
      const holder = room.record(work).with;
      if (holder.kind !== "agent") break;
      const move = sameParty(holder, juno)
        ? room.done(juno, work, commit)
        : room.send(holder, work);
      expect(move.ok).toBe(true);
    }
    expect(room.record(work)).toMatchObject({ with: OWNER, result: { commit }, state: "open" });
    // The worker and an agent outside the chain are still refused.
    expect(room.done(juno, work)).toMatchObject({ ok: false, code: "work_not_yours" });
    expect(room.done(orin, work)).toMatchObject({ ok: false, code: "work_not_yours" });
    // Taking says nothing more, for the owner as for the holder.
    expect(room.done(yuna, work, commit)).toMatchObject({
      ok: false,
      code: "work_take_has_no_verdict",
    });
    // The lead above the requester takes it, and the record closes.
    expect(room.done(yuna, work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ state: "done" });
  });

  it("leaves a result the owner stopped to the owner's word, not to an agent above", () => {
    // Stopping the requester that holds a result leaves the record with the owner, result and all.
    const room = new Room();
    const root = room.owner(yuna);
    const lead = room.given(yuna, haru, root);
    const work = room.given(haru, juno, lead);
    const commit = "c".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    room.stop(haru);
    expect(room.record(work)).toMatchObject({ with: OWNER, stopped: haru, result: { commit } });
    expect(room.done(yuna, work)).toMatchObject({ ok: false, code: "work_not_yours" });
    expect(room.record(work)).toMatchObject({ with: OWNER, state: "open" });
  });

  it("lets the requester take the result the owner holds, but not unapproved", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const commit = "b".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    const review = room.review(yuna, orin, root, work);
    expect(room.done(orin, review, commit, "problem").ok).toBe(true);
    for (let round = 0; round < 2; round += 1) {
      if (round > 0) expect(room.done(juno, work, commit).ok).toBe(true);
      expect(room.send(yuna, work).ok).toBe(true);
    }
    expect(room.record(work)).toMatchObject({ with: OWNER, result: { commit } });
    expect(room.done(yuna, work)).toMatchObject({ ok: false, code: "work_not_approved" });
    expect(room.send(yuna, review).ok).toBe(true);
    expect(room.done(orin, review, commit, "approve").ok).toBe(true);
    expect(room.done(yuna, work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ state: "done" });
  });

  it("has an approval or landing wait unchanged for a day, named by its code (ADR-0737)", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const commit = "d".repeat(40);
    expect(room.done(juno, work, commit).ok).toBe(true);
    for (const call of room.pending(nextDay)) room.deliver(call);
    const stale = (onMain: ReadonlySet<string> | null, now = nextDay) =>
      ownersWork(room.ledger, now, new Set(), onMain).map(({ record, reason, code }) => [
        record.itemId,
        reason,
        code,
      ]);
    // Without a Git reading, nobody can tell that the commit has not landed.
    expect(stale(null)).toEqual([]);
    expect(stale(new Set([commit]))).toEqual([]);
    expect(stale(new Set(), at)).toEqual([]);
    expect(stale(new Set())).toEqual([[work, "waiting_too_long", "landing"]]);
    // A review that asks for more, then a result no approval covers, waits for its holder instead.
    const review = room.review(yuna, orin, root, work);
    expect(room.done(orin, review, commit, "problem").ok).toBe(true);
    expect(room.send(yuna, work).ok).toBe(true);
    expect(room.done(juno, work, commit).ok).toBe(true);
    for (const call of room.pending(nextDay)) room.deliver(call);
    const after = new Date(Date.parse(nextDay) + 24 * 3_600_000).toISOString();
    expect(stale(new Set([commit]), after)).toEqual([[work, "waiting_too_long", "approval"]]);
  });
});
