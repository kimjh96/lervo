import { describe, expect, it } from "vitest";

import { ownerCallKeys, pendingWorkCalls } from "../src/work-record-calls.js";
import { dropWork } from "../src/work-record-drop.js";
import { foldWorkLedger, OWNER, type WorkAgent } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/** Yuna as the owner's delegate, reached in the conversation where it last started a session. */
const delegate: WorkAgent = { ...yuna, workspaceId: "wsp_delegate" };

const callsWith = (room: Room, to: WorkAgent | null = delegate): string[] => {
  const calls = pendingWorkCalls(room.ledger, at, to);
  for (const call of calls) room.deliver(call);
  return calls.map(
    (call) => `${call.agent.agentId.slice(4)}@${call.agent.workspaceId}:${call.itemId}`,
  );
};

/** Juno's conversation is removed after its lead Haru's, so its work goes to the owner. */
function removedWithoutLead() {
  const room = new Room();
  const root = room.owner(juno);
  const work = room.given(juno, orin, root);
  room.calls();
  room.gone(haru, haru);
  room.gone(juno, haru);
  expect(room.record(root)).toMatchObject({ with: OWNER, stopped: null });
  expect(room.record(work)).toMatchObject({ with: orin, requester: OWNER });
  return { room, root, work };
}

describe("calls the owner's delegate on what the owner holds (ADR-0768)", () => {
  it("calls the delegate once on the work of a removed conversation whose lead is gone", () => {
    // pli_487feac0: on 2026-12-08, 39 records sat with the owner, and no one was called on them.
    const { room, root } = removedWithoutLead();
    expect(room.pending()).toEqual([]);
    const revision = room.record(root).revision;
    expect(ownerCallKeys(room.ledger)).toEqual([`${root}@${revision}`]);
    expect(callsWith(room)).toEqual([`yuna@wsp_delegate:${root}`]);
    expect(ownerCallKeys(room.ledger)).toEqual([]);
    expect(callsWith(room)).toEqual([]);
    // The delegate's turn on it ends without a move: rule 2 judges only the record's own holder.
    const before = room.record(root);
    expect(room.end(delegate, root)).toMatchObject({ ok: true, events: [] });
    expect(room.record(root)).toBe(before);
    expect(callsWith(room)).toEqual([]);
  });

  it("calls it again only when the record changes again", () => {
    const { room, root } = removedWithoutLead();
    callsWith(room);
    room.ask(orin, room.given(orin, orin, null), OWNER);
    const asked = [...room.ledger.records.values()].find(
      (record) => record.question && record.with.kind === "owner",
    )!;
    expect(callsWith(room)).toEqual([`yuna@wsp_delegate:${asked.itemId}`]);
    expect(room.record(root).with).toEqual(OWNER);
  });

  it("calls it on work that went up to the owner and on a question to the owner", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.end(juno, root);
    room.calls();
    room.end(juno, root);
    expect(room.record(root)).toMatchObject({ with: OWNER, question: false });
    const question = room.given(orin, haru, null);
    room.calls();
    room.ask(haru, question, OWNER);
    expect(room.record(question)).toMatchObject({ with: OWNER, question: true });
    expect(callsWith(room)).toEqual([`yuna@wsp_delegate:${root}`, `yuna@wsp_delegate:${question}`]);
  });

  it("does not call it on what the owner stopped, on its own work, or without a delegate", () => {
    const { room } = removedWithoutLead();
    expect(callsWith(room, null)).toEqual([]);
    // The owner stopped it: it waits for the owner itself.
    const stopped = new Room();
    const root = stopped.owner(juno);
    stopped.calls();
    stopped.stop(juno);
    expect(stopped.record(root)).toMatchObject({ with: OWNER });
    expect(stopped.record(root).stopped).not.toBeNull();
    expect(callsWith(stopped)).toEqual([]);
    expect(ownerCallKeys(stopped.ledger)).toEqual([]);
    // Work the delegate did itself, which went up to the owner, is not sent back to it.
    const own = new Room();
    const mine = own.owner(yuna);
    own.end(yuna, mine);
    own.calls();
    own.end(yuna, mine);
    expect(own.record(mine)).toMatchObject({ with: OWNER, worker: yuna });
    expect(callsWith(own)).toEqual([]);
    // pli_5858e4bf: its key stays the same from pass to pass, so the CLI reads the registry for it
    // once, not on every pass, as pli_792894af would have made it on 2026-12-08.
    const key = [`${mine}@${own.record(mine).revision}`];
    expect(ownerCallKeys(own.ledger)).toEqual(key);
    callsWith(own);
    expect(ownerCallKeys(own.ledger)).toEqual(key);
  });

  it("does not call it on what the owner holds that is closed", () => {
    // pli_5858e4bf: 106 closed records the owner held on 2026-12-08 must call nobody.
    for (const aside of [false, true]) {
      const { room, root } = removedWithoutLead();
      const move = room.apply(
        dropWork(room.ledger, { itemId: root, by: delegate, aside, ownerDelegate: true }),
      );
      expect(move.ok).toBe(true);
      expect(room.record(root)).toMatchObject({
        with: OWNER,
        state: aside ? "aside" : "cancelled",
      });
      expect(ownerCallKeys(room.ledger)).toEqual([]);
      expect(callsWith(room)).toEqual([]);
    }
  });

  it("does not offer it again a call that missed for the last time at this revision", () => {
    const { room, root } = removedWithoutLead();
    const { revision } = room.record(root);
    for (let miss = 0; miss < 2; miss += 1)
      room.ledger = foldWorkLedger(
        [
          {
            type: "plan.work.undelivered",
            payload: { itemId: root, revision, code: "session_failed" },
          },
        ],
        room.ledger,
      );
    expect(room.ledger.undelivered.get(root)).toMatchObject({ revision, final: true });
    expect(ownerCallKeys(room.ledger)).toEqual([]);
    expect(callsWith(room)).toEqual([]);
  });

  it("calls the delegate on its own work first, so the owner's list never starves it", () => {
    const { room, root } = removedWithoutLead();
    const asked = room.given(orin, delegate, null);
    expect(callsWith(room)).toEqual([`yuna@wsp_delegate:${asked}`, `yuna@wsp_delegate:${root}`]);
  });

  it("calls nobody while the delegate's conversation is held", () => {
    const { room } = removedWithoutLead();
    room.gone(delegate, haru);
    expect(callsWith(room)).toEqual([]);
  });
});
