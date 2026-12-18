import { describe, expect, it } from "vitest";

import {
  callMadeAt,
  pendingWorkCalls,
  whyNotCalled,
  type WorkCall,
} from "../src/work-record-calls.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const RESET = "2026-12-02T11:00:00.000Z";
const delegate: WorkAgent = { ...yuna, workspaceId: "wsp_delegate" };

/**
 * The call each open record would make on its agent now, pending or not: a record an agent holds
 * without a result calls at its call revision, and every other at each revision.
 */
const asked = (room: Room, itemId: string, agent: WorkAgent): WorkCall => {
  const record = room.record(itemId);
  const made =
    record.with.kind === "agent" && record.result === null ? record.callRevision : record.revision;
  return { itemId, revision: record.revision, made, agent };
};

describe("why a call a look found before is no longer pending (pli_85032d49)", () => {
  it("names nothing while the call is pending, and the delivery once it was delivered", () => {
    const room = new Room();
    const work = room.given(juno, orin, room.owner(juno));
    const call = asked(room, work, orin);
    expect(room.pending()).toContainEqual(call);
    expect(whyNotCalled(room.ledger, call, at)).toBeNull();
    room.deliver(call);
    expect(whyNotCalled(room.ledger, call, at)).toBe("called");
    // A record that changed again after its call was delivered keeps that call delivered.
    room.end(orin, work);
    expect(room.record(work).revision).toBeGreaterThan(call.revision);
    expect(whyNotCalled(room.ledger, call, at)).toBe("called");
  });

  it("keeps a call pending through a change that makes no call, and names one that makes a new call (Orin, #1839)", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const call = asked(room, work, orin);
    // Handing the parent on moves the record to its next revision and calls nobody on it.
    room.hand(juno, root, haru);
    const record = room.record(work);
    expect(record.revision).toBeGreaterThan(call.revision);
    expect(record.callRevision).toBe(call.made);
    expect(room.pending()).toContainEqual({ ...call, revision: record.revision });
    expect(whyNotCalled(room.ledger, call, at)).toBeNull();
    // The worker's usage limit sends it back to the requester, a change that calls it anew.
    room.end(orin, work, { ending: { kind: "limited", until: RESET } });
    expect(room.record(work).callRevision).toBeGreaterThan(call.made);
    expect(whyNotCalled(room.ledger, call, at)).toBe("changed");
  });

  it("follows a result's call by the revision the result came at, not the work's call revision (Orin, #1839)", () => {
    const room = new Room();
    const work = room.given(juno, orin, null);
    room.calls();
    room.done(orin, work, "abc1234");
    const record = room.record(work);
    // The result moved the record on and left the call revision at the assignment's.
    expect(record.callRevision).toBeLessThan(record.revision);
    // Written out, not by `asked`: a result calls its requester at every revision.
    const call: WorkCall = {
      itemId: work,
      revision: record.revision,
      made: record.revision,
      agent: juno,
    };
    expect(room.pending()).toContainEqual(call);
    expect(whyNotCalled(room.ledger, call, at)).toBeNull();
    expect(callMadeAt(room.ledger, call)).toBe(room.ledger.changedAt.get(work));
    // The assignment's call is not this one: the result made a new call.
    expect(whyNotCalled(room.ledger, { ...call, made: record.callRevision }, at)).toBe("changed");
  });

  it("names a record that changed, one that ended, and one that is not read", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const before = asked(room, work, orin);
    room.end(orin, work, { ending: { kind: "limited", until: RESET } });
    room.drop(juno, work);
    expect(whyNotCalled(room.ledger, before, at)).toBe("changed");
    expect(whyNotCalled(room.ledger, asked(room, work, orin), at)).toBe("not_open");
    expect(
      whyNotCalled(room.ledger, { ...before, itemId: "pli_000000000000000000000fff" }, at),
    ).toBe("gone");
  });

  it("names the hold of an agent while it is in force, and nothing once it ran out", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    room.calls();
    room.end(orin, work, { ending: { kind: "limited", until: RESET } });
    const other = room.given(juno, orin, root);
    const call = asked(room, other, orin);
    expect(room.pending()).not.toContainEqual(call);
    expect(whyNotCalled(room.ledger, call, at)).toBe("hold_limited");
    expect(room.pending(RESET)).toContainEqual(call);
    expect(whyNotCalled(room.ledger, call, RESET)).toBeNull();
  });

  it("names a call on another agent or conversation as moved, and the delegate's own work", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.end(juno, root);
    room.calls();
    room.end(juno, root);
    expect(room.record(root)).toMatchObject({ with: OWNER });
    const onDelegate = asked(room, root, delegate);
    expect(pendingWorkCalls(room.ledger, at, delegate)).toContainEqual(onDelegate);
    expect(whyNotCalled(room.ledger, onDelegate, at, delegate)).toBeNull();
    // The delegate now works in another conversation, or there is none: this call is not made.
    expect(whyNotCalled(room.ledger, onDelegate, at, { ...delegate, workspaceId: "wsp_new" })).toBe(
      "moved",
    );
    expect(whyNotCalled(room.ledger, onDelegate, at)).toBe("moved");
    // Juno is the delegate: its own work is not called on the owner's behalf.
    expect(whyNotCalled(room.ledger, asked(room, root, juno), at, juno)).toBe("own_work");
  });

  it("agrees with the pending calls on every record of a room, by the same decisions", () => {
    const room = new Room();
    const root = room.owner(juno);
    const work = room.given(juno, orin, root);
    const review = room.given(juno, haru, root);
    room.calls();
    room.done(orin, work, "abc1234");
    room.end(haru, review, { ending: { kind: "limited", until: RESET } });
    for (const now of [at, RESET]) {
      const pending = pendingWorkCalls(room.ledger, now, delegate);
      for (const record of room.ledger.records.values()) {
        const agent = record.with.kind === "agent" ? record.with : delegate;
        const call = asked(room, record.itemId, agent);
        const listed = pending.some(
          (item) => item.itemId === call.itemId && item.agent.agentId === agent.agentId,
        );
        expect([
          record.itemId,
          now,
          whyNotCalled(room.ledger, call, now, delegate) === null,
        ]).toEqual([record.itemId, now, listed]);
      }
    }
  });
});
