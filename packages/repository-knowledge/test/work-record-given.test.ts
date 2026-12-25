import { describe, expect, it } from "vitest";

import { foldWorkLedger, LERVO, OWNER } from "../src/work-record.js";
import {
  ownerMessageUnread,
  ownerMessageUnsure,
  ownerTookBack,
  ownerWrote,
} from "../src/work-record-owner-acts.js";
import { ownersWork } from "../src/work-record-owner.js";
import { handedWaitEnded, handWait } from "../src/work-record-waits.js";
import { at, juno, orin, Room, yuna } from "./work-record-fixture.js";

const later = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();

function back(room: Room, messageId: string) {
  return room.apply(ownerTookBack(room.ledger, messageId));
}
function wrote(room: Room, itemId: string, more: object = {}) {
  return room.apply(
    ownerWrote(room.ledger, {
      agent: juno,
      itemId,
      title: "The owner's message",
      startsTurn: true,
      now: at,
      ...more,
    }),
  );
}

describe("a message no agent got (ADR-0700)", () => {
  it("leaves nothing of a record it alone made, also when the owner stopped meanwhile", () => {
    for (const stops of [false, true]) {
      const room = new Room();
      const message = room.owner(juno);
      if (stops) room.stop(juno);
      back(room, message);
      expect(room.record(message).state).toBe("cancelled");
      expect(room.pending()).toEqual([]);
      // The stop itself stays.
      expect(room.ledger.holds.size).toBe(stops ? 1 : 0);
    }
  });

  it("leaves a record it joined with the owner, and calls nobody", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.done(yuna, root);
    wrote(room, room.newId());
    const second = room.newId();
    wrote(room, second);
    back(room, second);
    expect(room.record(root).state).toBe("open");
    expect(room.pending()).toEqual([]);
    expect(room.ledger.undelivered.get(root)).toMatchObject({
      code: "message_returned",
      final: true,
    });
  });

  it("changes nothing once a later message stands for it, or its work went on", () => {
    const room = new Room();
    const first = room.owner(juno);
    wrote(room, room.newId());
    const { ledger } = room;
    back(room, first);
    expect(room.ledger).toEqual(ledger);
    const other = new Room();
    const root = other.owner(juno);
    other.given(juno, orin, root);
    const before = other.ledger;
    back(other, root);
    expect(other.ledger).toEqual(before);
    back(other, other.newId());
    expect(other.ledger).toEqual(before);
  });
});

describe("a message no agent is known to have got (pli_9f7f2dc2)", () => {
  const unsure = (room: Room, messageId: string) =>
    room.apply(ownerMessageUnsure(room.ledger, messageId));

  it("marks the revision a later message joined, and calls nobody for it", () => {
    const room = new Room();
    const first = room.owner(juno);
    const marked = ownerMessageUnsure(room.ledger, first);
    room.apply(marked);
    expect(room.ledger.undelivered.get(first)).toMatchObject({ revision: 1, final: true });
    // The mark is the move's only event and names no party, so no change of the record is said to
    // be the owner's (pli_28645ebe). A move that also changed the record would fail here first.
    expect(marked).toMatchObject({
      ok: true,
      events: [
        { type: "plan.work.undelivered", payload: { itemId: first, revision: 1, code: "unknown" } },
      ],
    });
    // The owner's next message joins the record without a turn, and is unsure as well.
    const second = room.newId();
    wrote(room, second, { startsTurn: false });
    expect(room.record(first).revision).toBe(2);
    unsure(room, second);
    expect(room.ledger.undelivered.get(first)).toMatchObject({
      revision: 2,
      code: "unknown",
      final: true,
    });
    expect(room.pending()).toEqual([]);
  });

  it("marks nothing once the record's work went on after the message", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.hand(juno, root, orin);
    expect(room.record(root)).toMatchObject({ state: "open", revision: 2 });
    const before = room.ledger;
    unsure(room, root);
    expect(room.ledger).toEqual(before);
  });
});

describe("a message its agent never read before its process ended (pli_bd37dd56)", () => {
  /** The owner writes into the running turn of the record's own agent, and that turn ends. */
  function joinedRunningTurn() {
    const room = new Room();
    const root = room.owner(juno);
    const message = room.newId();
    wrote(room, message, { startsTurn: false });
    const joined = room.record(root).revision;
    room.end(juno, root);
    return { room, root, message, joined };
  }

  it("marks the record its turn's end gave again, and calls nobody for it", () => {
    const { room, root, message, joined } = joinedRunningTurn();
    const { revision } = room.record(root);
    expect(room.record(root)).toMatchObject({ state: "open", with: juno });
    expect(revision).toBeGreaterThan(joined);
    // Unsure alone takes the turn's end for work on the message, and marks nothing.
    const before = room.ledger;
    room.apply(ownerMessageUnsure(room.ledger, message));
    expect(room.ledger).toEqual(before);
    room.apply(ownerMessageUnread(room.ledger, message, juno));
    expect(room.ledger.undelivered.get(root)).toEqual({ revision, code: "unknown", final: true });
    expect(room.pending()).toEqual([]);
    expect(
      ownersWork(room.ledger, at).map(({ record, reason, code }) => [record.itemId, reason, code]),
    ).toEqual([[root, "not_started", "unknown"]]);
    // A core after this one finds the same: it writes no second mark.
    expect(ownerMessageUnread(room.ledger, message, juno)).toMatchObject({ ok: true, events: [] });
  });

  it("leaves the call of a record its turn's end gave to another agent", () => {
    const { room, root, message } = joinedRunningTurn();
    room.hand(juno, root, orin);
    const before = room.ledger;
    room.apply(ownerMessageUnread(room.ledger, message, juno));
    expect(room.ledger).toEqual(before);
    expect(room.pending().map(({ itemId }) => itemId)).toEqual([root]);
  });

  it("leaves the call another agent's result made while that turn ran (pli_2bfc883a)", () => {
    const room = new Room();
    const root = room.owner(juno);
    const child = room.given(juno, orin, root);
    const message = room.newId();
    wrote(room, message, { startsTurn: false });
    room.done(orin, child);
    room.end(juno, root);
    const { revision } = room.record(root);
    expect(room.ledger.notByWorker.get(root)).toBeGreaterThan(
      room.ledger.messages.get(message)!.revision,
    );
    const before = room.ledger;
    room.apply(ownerMessageUnread(room.ledger, message, juno));
    expect(room.ledger).toEqual(before);
    expect(room.pending().map(({ itemId, revision: at }) => [itemId, at])).toEqual([
      [root, revision],
    ]);
  });

  it("leaves the call a wait's end made while another turn ran (pli_2bfc883a)", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.calls();
    const since = later(1);
    room.apply(
      handWait(room.ledger, {
        itemId: root,
        agent: juno,
        on: "run",
        now: since,
        until: later(121),
      }),
    );
    const other = room.given(orin, juno, null, "Other work");
    room.calls();
    const message = room.newId();
    wrote(room, message, { startsTurn: false, now: later(2) });
    expect(room.ledger.messages.get(message)?.itemId).toBe(root);
    const ended = {
      itemId: root,
      since,
      ended: "met",
      exit: { exitCode: 0, signal: null },
    } as const;
    room.apply(handedWaitEnded(room.ledger, ended));
    room.end(juno, other);
    const { revision } = room.record(root);
    expect(room.ledger.notByWorker.get(root)).toBe(revision);
    const before = room.ledger;
    room.apply(ownerMessageUnread(room.ledger, message, juno));
    expect(room.ledger).toEqual(before);
    expect(
      room
        .pending()
        .filter(({ itemId }) => itemId === root)
        .map(({ revision: at }) => at),
    ).toEqual([revision]);
  });
});

describe("a call no agent got (ADR-0700)", () => {
  it("is not taken as given any more, and is offered once more", () => {
    const room = new Room();
    const work = room.given(yuna, juno, room.owner(yuna));
    const [call] = room.pending();
    room.deliver(call!);
    const missed = () => {
      room.ledger = foldWorkLedger(
        [
          {
            type: "plan.work.undelivered",
            payload: { itemId: work, revision: call!.revision, code: "session_ended" },
          },
        ],
        room.ledger,
      );
    };
    missed();
    expect(room.pending()).toEqual([call]);
    room.deliver(call!);
    missed();
    expect(room.pending()).toEqual([]);
  });

  it("that comes late says nothing of a later call of the same work", () => {
    const room = new Room();
    const work = room.given(yuna, juno, room.owner(yuna));
    const [first] = room.pending();
    room.deliver(first!);
    room.end(juno, work);
    const [again] = room.pending();
    room.deliver(again!);
    room.ledger = foldWorkLedger(
      [
        {
          type: "plan.work.undelivered",
          payload: { itemId: work, revision: again!.revision, code: "unknown" },
        },
        {
          type: "plan.work.undelivered",
          payload: { itemId: work, revision: first!.revision, code: "session_ended" },
        },
      ],
      room.ledger,
    );
    expect(room.ledger.undelivered.get(work)).toMatchObject({
      revision: again!.revision,
      code: "unknown",
    });
  });
});

describe("who made the change (pli_28645ebe)", () => {
  it("is the owner for the owner's message and stop", () => {
    const room = new Room();
    const message = room.owner(juno);
    expect(room.ledger.causedBy.get(message)).toEqual(OWNER);
    room.stop(juno);
    expect(room.record(message).stopped).toEqual(juno);
    expect(room.ledger.causedBy.get(message)).toEqual(OWNER);
  });

  it("is Lervo for a message it takes back and for records a retirement moves", () => {
    const room = new Room();
    const message = room.owner(juno);
    back(room, message);
    expect(room.record(message).state).toBe("cancelled");
    expect(room.ledger.causedBy.get(message)).toEqual(LERVO);
    const moved = new Room();
    const root = moved.owner(yuna);
    const work = moved.given(yuna, juno, root);
    moved.gone(juno, yuna);
    expect(moved.record(work).with).toEqual(yuna);
    // Lervo picked Yuna by the rules; no owner's message called her.
    expect(moved.ledger.causedBy.get(work)).toEqual(LERVO);
  });
});

describe("a retired agent (ADR-0700)", () => {
  it("stays gone when the owner writes to it, and gets no record", () => {
    const room = new Room();
    room.owner(juno);
    room.gone(juno, yuna);
    const before = room.ledger;
    wrote(room, room.newId(), { retired: true, saidAt: later(1) });
    expect(room.ledger).toEqual(before);
  });

  it("is not the same as a conversation that was removed and opened again", () => {
    const room = new Room();
    room.gone(juno, yuna);
    const message = room.newId();
    wrote(room, message, { saidAt: later(1) });
    expect(room.ledger.holds.size).toBe(0);
    expect(room.record(message).state).toBe("open");
  });
});
