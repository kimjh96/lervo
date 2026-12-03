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
