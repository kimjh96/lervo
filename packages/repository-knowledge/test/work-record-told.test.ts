import { describe, expect, it } from "vitest";

import {
  bringsNewResult,
  stillToTell,
  toldCallEvents,
  type WorkToldCall,
} from "../src/work-record-told.js";
import { endToldCalls, type WorkTurnEnding } from "../src/work-record-turns.js";
import { haru, juno, Room, yuna } from "./work-record-fixture.js";

const X = "a".repeat(40);
const toldAt = "2026-12-02T10:05:00.000Z";

/**
 * Yuna works on the owner's message while Haru's result on work she gave out on its own comes
 * back: the call for it is due, and her running turn is told it at a tool call.
 */
function resultWhileRunning() {
  const room = new Room();
  const side = room.given(yuna, haru, null);
  room.end(yuna, side);
  expect(room.calls()).toEqual([`haru:${side}`]);
  const root = room.owner(yuna);
  room.calls();
  expect(room.done(haru, side, X).ok).toBe(true);
  room.end(haru, side, { changedFiles: true });
  const [call] = room.pending();
  expect(call).toMatchObject({ itemId: side, agent: yuna });
  const told: WorkToldCall = {
    itemId: side,
    revision: call!.revision,
    toldAt,
    shown: room.shown(side),
  };
  return { room, root, side, told };
}

describe("a call told to a running turn (ADR-0700, pli_e6d6146a)", () => {
  it("is recorded as called when the turn ends, and its result is taken with the turn's own", () => {
    const { room, root, side, told } = resultWhileRunning();
    expect(room.done(yuna, root).ok).toBe(true);
    expect(room.end(yuna, root, { told: [told] }).ok).toBe(true);
    expect(room.ledger.called.get(side)).toBe(told.revision);
    expect(room.record(side).state).toBe("done");
    // Nothing is called again after the turn: the turn had it.
    expect(room.calls()).toEqual([]);
  });

  it("is called after the turn when it was not told", () => {
    const { room, root, side } = resultWhileRunning();
    expect(room.done(yuna, root).ok).toBe(true);
    room.end(yuna, root);
    expect(room.record(side).state).toBe("open");
    expect(room.calls()).toEqual([`yuna:${side}`]);
  });

  it("is judged like the turn's own record after a turn that failed, and called again", () => {
    const { room, root, side, told } = resultWhileRunning();
    expect(room.done(yuna, root).ok).toBe(true);
    room.end(yuna, root, { told: [told], ending: { kind: "failed" } });
    // The failed turn had it, so its result is not taken; rule 2 calls its record again.
    expect(room.record(side)).toMatchObject({ state: "open", again: true });
    expect(room.calls()).toEqual([`yuna:${side}`]);
  });

  it("is not recorded after a turn that met the usage limit, and waits for the limit", () => {
    const { room, root, side, told } = resultWhileRunning();
    room.end(yuna, root, { told: [told], ending: { kind: "limited", until: null } });
    expect(room.ledger.called.get(side) ?? 0).toBeLessThan(told.revision);
    expect(room.record(side).state).toBe("open");
  });

  it("is not recorded after a turn its owner stopped", () => {
    const { room, root, side, told } = resultWhileRunning();
    room.end(yuna, root, { told: [told], ending: { kind: "stopped" } });
    expect(room.ledger.called.get(side) ?? 0).toBeLessThan(told.revision);
  });
});

/**
 * Haru's turn is for work of Yuna's while Juno's review of it comes back with a problem
 * (pli_7c7f2b7e). `told` is the call it makes, as the running turn is told it.
 */
function reviewWhileRunning() {
  const room = new Room();
  const work = room.given(yuna, haru, null);
  room.calls();
  const step = room.given(haru, juno, work);
  room.end(haru, work);
  room.calls();
  expect(bringsNewResult(room.ledger, work)).toBe(false);
  expect(room.done(juno, step, X).ok).toBe(true);
  const [call] = room.pending();
  expect(call).toMatchObject({ itemId: work, agent: haru });
  const told: WorkToldCall = {
    itemId: work,
    revision: call!.revision,
    toldAt,
    shown: room.shown(work),
  };
  return { room, work, step, told };
}

describe("a result under the record the running turn is for (pli_7c7f2b7e)", () => {
  it("is new to the turn until a call shows it", () => {
    const { room, work } = reviewWhileRunning();
    expect(bringsNewResult(room.ledger, work)).toBe(true);
    room.calls();
    expect(bringsNewResult(room.ledger, work)).toBe(false);
    expect(bringsNewResult(room.ledger, "pli_000000000000000000000fff")).toBe(false);
  });

  it("is taken at the end of the turn that was told it, and the record is judged by rule 2", () => {
    const { room, work, step, told } = reviewWhileRunning();
    expect(told.shown).toMatchObject([{ itemId: step }]);
    room.end(haru, work, { shown: [], told: [told] });
    expect(room.ledger.called.get(work)).toBe(told.revision);
    expect(room.record(step).state).toBe("done");
    expect(room.record(work)).toMatchObject({ state: "open", again: true, urgent: false });
  });

  it("stays open and is called with when the turn was not told it, or failed", () => {
    for (const end of ["untold", "failed"] as const) {
      const { room, work, step, told } = reviewWhileRunning();
      const failed = { told: [told], ending: { kind: "failed" } } as const;
      room.end(haru, work, { shown: [], ...(end === "failed" ? failed : {}) });
      expect(room.record(step).state, end).toBe("open");
      expect(room.calls(), end).toEqual([`haru:${work}`]);
    }
  });

  it("is not recorded as called after a turn its owner stopped", () => {
    const { room, work, told } = reviewWhileRunning();
    room.end(haru, work, { told: [told], ending: { kind: "stopped" } });
    expect(room.ledger.called.get(work) ?? 0).toBeLessThan(told.revision);
  });
});

describe("the events of the calls a turn was told", () => {
  it("records each call once, and none at or below the revision called already", () => {
    const { room, side, told } = resultWhileRunning();
    const again = { ...told, toldAt: "2026-12-02T10:06:00.000Z" };
    const older = { ...told, revision: told.revision - 1 };
    room.deliver({ itemId: side, revision: told.revision - 1 } as never);
    expect(toldCallEvents(room.ledger, [told, again, older])).toEqual([
      {
        type: "plan.work.called",
        payload: { itemId: side, revision: told.revision, providerSessionDigest: null, toldAt },
      },
    ]);
  });
});

describe("whether an offered call is still to be told", () => {
  it("is so while its record is open at the revision offered and not called since", () => {
    const { room, side, told } = resultWhileRunning();
    expect(stillToTell(room.ledger, told)).toBe(true);
    expect(stillToTell(room.ledger, { itemId: side, revision: told.revision - 1 })).toBe(false);
    expect(stillToTell(room.ledger, { itemId: "pli_000000000000000000000fff", revision: 1 })).toBe(
      false,
    );
    room.deliver({ itemId: side, revision: told.revision } as never);
    expect(stillToTell(room.ledger, told)).toBe(false);
  });

  it("is not so once the record changed or ended", () => {
    const { room, side, told } = resultWhileRunning();
    expect(room.hand(yuna, side, juno).ok).toBe(true);
    expect(stillToTell(room.ledger, told)).toBe(false);
    const ended = resultWhileRunning();
    expect(ended.room.drop(yuna, ended.side).ok).toBe(true);
    expect(stillToTell(ended.room.ledger, ended.told)).toBe(false);
  });
});

// Bora on #1714: a turn for no record, such as one the owner began in the terminal.
describe("a call told to a running turn that was for no record", () => {
  const endFor = (room: Room, told: WorkToldCall, ending: WorkTurnEnding) =>
    room.apply(
      endToldCalls(room.ledger, { agent: yuna, told: [told], ending, changedFiles: false }),
    );

  it("is recorded as called when the turn ends, and its result is taken", () => {
    const { room, side, told } = resultWhileRunning();
    expect(endFor(room, told, { kind: "normal" }).ok).toBe(true);
    expect(room.ledger.called.get(side)).toBe(told.revision);
    expect(room.record(side).state).toBe("done");
    expect(room.calls()).toEqual([]);
  });

  it("is judged by rule 2 after a turn that failed, and called once more for that", () => {
    const { room, side, told } = resultWhileRunning();
    endFor(room, told, { kind: "failed" });
    expect(room.ledger.called.get(side)).toBe(told.revision);
    expect(room.record(side)).toMatchObject({ state: "open", again: true });
    expect(room.record(side).revision).toBeGreaterThan(told.revision);
  });

  it("is not recorded after a turn that met the usage limit or that its owner stopped", () => {
    for (const ending of [{ kind: "limited", until: null }, { kind: "stopped" }] as const) {
      const { room, side, told } = resultWhileRunning();
      expect(endFor(room, told, ending)).toEqual({
        ok: true,
        itemId: yuna.workspaceId,
        events: [],
      });
      expect(room.ledger.called.get(side) ?? 0).toBeLessThan(told.revision);
      expect(room.calls()).toEqual([`yuna:${side}`]);
    }
  });
});
