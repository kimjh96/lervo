import { describe, expect, it } from "vitest";

import { foldWorkLedger, OWNER } from "../src/work-record.js";
import { juno, Room, yuna } from "./work-record-fixture.js";

const [ONE, TWO] = [`sha256:${"1".repeat(64)}`, `sha256:${"2".repeat(64)}`];

function given() {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  return { room, root, work };
}
const undelivered = (room: Room, itemId: string, code: string, revision = 1) => {
  room.ledger = foldWorkLedger(
    [{ type: "plan.work.undelivered", payload: { itemId, revision, code } }],
    room.ledger,
  );
};

describe("calls that did not arrive (ADR-0700)", () => {
  it("offers a returned call once more, and then leaves it to the owner's list", () => {
    const { room, work } = given();
    undelivered(room, work, "session_failed");
    expect(room.pending().map(({ itemId }) => itemId)).toEqual([work]);
    undelivered(room, work, "session_failed");
    expect(room.pending()).toEqual([]);
    expect(room.ledger.undelivered.get(work)).toMatchObject({
      code: "session_failed",
      final: true,
    });
  });

  it("never offers again what may already be written, or what the owner stopped", () => {
    for (const code of ["unknown", "owner_stopped"]) {
      const { room, work } = given();
      undelivered(room, work, code);
      expect(room.pending()).toEqual([]);
    }
  });

  it("forgets a failure of an older revision, and one whose call arrived after all", () => {
    const { room, work } = given();
    undelivered(room, work, "unknown");
    room.ask(juno, work, yuna);
    room.send(yuna, work);
    expect(room.pending().map(({ itemId }) => itemId)).toEqual([work]);
    const other = given();
    undelivered(other.room, other.work, "session_failed");
    other.room.deliver(other.room.pending()[0]!);
    // It is given now. That it was returned once stays known, so a second return is the last.
    expect(other.room.ledger.undelivered.get(other.work)?.final).toBe(false);
    expect(other.room.pending()).toEqual([]);
    undelivered(other.room, other.work, "unknown");
    other.room.ledger = foldWorkLedger(
      [{ type: "plan.work.called", payload: { itemId: other.work, revision: 1 } }],
      other.room.ledger,
    );
    expect(other.room.ledger.undelivered.has(other.work)).toBe(false);
  });
});

describe("which record a session's turn is for (ADR-0700)", () => {
  it("is the last call the session took, also after a restart", () => {
    const { room, root, work } = given();
    const called = (itemId: string, providerSessionDigest: string | null) =>
      foldWorkLedger(
        [
          {
            type: "plan.work.called",
            payload: { itemId, revision: room.record(itemId).revision, providerSessionDigest },
          },
        ],
        room.ledger,
      );
    room.ledger = called(root, ONE);
    room.ledger = called(work, TWO);
    expect(room.ledger.sessions.get(ONE)).toMatchObject({ itemId: root });
    expect(room.ledger.sessions.get(TWO)).toMatchObject({ itemId: work, revision: 1 });
    room.ledger = called(work, ONE);
    expect(room.ledger.sessions.get(ONE)).toMatchObject({ itemId: work });
  });

  it("knows who made the change that calls", () => {
    const { room, work } = given();
    expect(room.ledger.causedBy.get(work)).toEqual(yuna);
    room.ask(juno, work, OWNER);
    expect(room.ledger.causedBy.get(work)).toEqual(juno);
  });
});

describe("the order of calls (pli_aaea7272)", () => {
  /** One pass of the work room: the first call due for each agent goes out, as it is delivered. */
  const pass = (room: Room): string[] => {
    const taken = new Set<string>();
    const made: string[] = [];
    for (const call of room.pending()) {
      if (taken.has(call.agent.agentId)) continue;
      taken.add(call.agent.agentId);
      room.deliver(call);
      made.push(call.itemId);
    }
    return made;
  };

  it("starts a newer call for a busy agent while an older record keeps changing", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const old = room.given(yuna, juno, root);
    expect(pass(room)).toEqual([old]);
    let newer = "";
    const reached: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      // Before each pass the older record comes back to Juno changed, as Noel's did on 2026-12-07.
      room.ask(juno, old, yuna);
      room.send(yuna, old);
      if (turn === 0) newer = room.given(yuna, juno, root, "newer");
      reached.push(...pass(room).filter((itemId) => itemId !== root));
    }
    // The newer call waits only for the one call that fell due before it.
    expect(reached).toEqual([old, newer, old, old]);
  });

  it("keeps the order in which calls fell due, not the order records were made", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const old = room.given(yuna, juno, root);
    pass(room);
    const newer = room.given(yuna, juno, root, "newer");
    room.ask(juno, old, yuna);
    room.send(yuna, old);
    expect(room.pending().filter(({ agent }) => agent.agentId === juno.agentId)).toEqual([
      expect.objectContaining({ itemId: newer }),
      expect.objectContaining({ itemId: old }),
    ]);
  });
});
