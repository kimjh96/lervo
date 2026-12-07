import { describe, expect, it } from "vitest";

import { finishWork } from "../src/work-record-moves.js";
import { lervoAsks, lervoCloses, lervoOpenRecord } from "../src/work-record-lervo.js";
import { ownersWork } from "../src/work-record-owner.js";
import { LERVO, partyKey, partyName } from "../src/work-record.js";
import { haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

// ADR-0726 decision 4 (pli_f14835b3): Lervo is a party that is read before it is written.
// pli_3a8cf156: a check of Lervo's opens one record per finding, and closes it.

const title = "Fix the way out that let memory grow";
const ask = (room: Room, itemId: string, to = orin, since = "2026-12-06T00:00:00.000Z") =>
  room.apply(
    lervoAsks(room.ledger, {
      itemId,
      to,
      title,
      doneWhen: "The next week does not grow",
      now: "2026-12-06T10:00:00.000Z",
      since,
    }),
  );

describe("Lervo as a party of work records", () => {
  it("is keyed and named as itself, never as an agent", () => {
    expect(partyKey(LERVO)).toBe("lervo");
    expect(partyName(LERVO)).toBe("Lervo");
    expect(partyKey(orin)).not.toBe("lervo");
  });

  it("takes the result of work it asked for, and nothing of it waits for the owner", () => {
    const room = new Room();
    const itemId = `pli_${"7".repeat(24)}`;
    expect(ask(room, itemId).ok).toBe(true);
    const done = room.apply(
      finishWork(room.ledger, {
        itemId,
        by: orin,
        turnItemId: itemId,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: "2026-12-06T11:00:00.000Z",
      }),
    );
    expect(done.ok).toBe(true);
    // The result waits for Lervo's own check; it is not closed, and it is not the owner's.
    expect(room.record(itemId)).toMatchObject({ state: "open", with: LERVO });
    expect(ownersWork(room.ledger, "2026-12-06T12:00:00.000Z")).toEqual([]);
  });

  it("opens one record per finding, whoever and whenever the check names it again", () => {
    const room = new Room();
    const first = room.newId();
    expect(ask(room, first)).toMatchObject({ ok: true, itemId: first });
    expect(room.record(first)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: orin,
      with: orin,
    });
    // Another week's id and another maintainer: the record already open, unchanged.
    expect(ask(room, room.newId(), haru)).toEqual({ ok: true, itemId: first, events: [] });
    expect(room.record(first).worker).toEqual(orin);
    expect(lervoOpenRecord(room.ledger, title)?.itemId).toBe(first);
  });

  it("gives an open record whose worker is gone to the agent named now, and asks none gone", () => {
    const room = new Room();
    const itemId = room.newId();
    ask(room, itemId);
    room.gone(orin, yuna);
    // Retirement left it with Lervo, its requester; nobody would fix it.
    expect(room.record(itemId)).toMatchObject({ state: "open", worker: orin, with: LERVO });
    expect(ask(room, room.newId(), orin)).toMatchObject({ ok: false, code: "work_worker_gone" });
    const handed = ask(room, room.newId(), juno);
    expect(handed).toMatchObject({ ok: true, itemId });
    expect(room.record(itemId)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: juno,
      with: juno,
    });
    // A fresh finding is not opened for a gone agent either.
    const fresh = room.newId();
    expect(
      lervoAsks(room.ledger, {
        itemId: fresh,
        to: orin,
        title: "Another finding",
        doneWhen: "Gone",
        now: "2026-12-06T10:00:00.000Z",
        since: "2026-12-06T00:00:00.000Z",
      }),
    ).toMatchObject({ ok: false, code: "work_worker_gone" });
  });

  it("sends a result given before the span the check judged back to its worker, and keeps one given within it", () => {
    const room = new Room();
    const itemId = room.newId();
    ask(room, itemId);
    const commit = "c".repeat(40);
    room.apply(
      finishWork(room.ledger, {
        itemId,
        by: orin,
        turnItemId: itemId,
        result: { commit, branch: null, verdict: null, messageDigest: null },
        now: "2026-12-06T11:00:00.000Z",
      }),
    );
    expect(room.record(itemId)).toMatchObject({ state: "open", with: LERVO });
    // The check judged a span the result came within: it may yet be what stops the growth.
    expect(ask(room, room.newId(), haru)).toEqual({ ok: true, itemId, events: [] });
    expect(room.record(itemId).with).toEqual(LERVO);
    // A later span still finds the same thing: the result did not fix it, so its worker gets the
    // record back, as a requester sends back a result that falls short, and nobody else does.
    const later = "2026-12-14T00:00:00.000Z";
    expect(ask(room, room.newId(), haru, later)).toMatchObject({ ok: true, itemId });
    expect(room.record(itemId)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: orin,
      with: orin,
      result: null,
      sentBack: { commit, by: [LERVO] },
    });
    expect(room.ledger.causes.get(itemId)).toBe("returned");
    // With its worker again, the record is kept as it is.
    expect(ask(room, room.newId(), haru, later)).toEqual({ ok: true, itemId, events: [] });
  });

  it("closes the open record, held by its worker or given back, and reopens no ended id", () => {
    const room = new Room();
    expect(lervoCloses(room.ledger, title)).toEqual({ ok: true, itemId: "", events: [] });
    const held = room.newId();
    ask(room, held);
    expect(room.apply(lervoCloses(room.ledger, title)).ok).toBe(true);
    expect(room.record(held)).toMatchObject({ state: "done", with: orin });
    // The same id is ended: asking for it again is refused, not reopened.
    expect(ask(room, held)).toMatchObject({ ok: false, code: "work_ended", itemId: held });
    const given = room.newId();
    ask(room, given);
    room.apply(
      finishWork(room.ledger, {
        itemId: given,
        by: orin,
        turnItemId: given,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: "2026-12-06T11:00:00.000Z",
      }),
    );
    expect(room.record(given).with).toEqual(LERVO);
    room.apply(lervoCloses(room.ledger, title));
    expect(room.record(given).state).toBe("done");
    expect(lervoOpenRecord(room.ledger, title)).toBeUndefined();
  });
});
