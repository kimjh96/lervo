import { describe, expect, it } from "vitest";

import { handedWaitEnded, handWait, waitsRunOut } from "../src/work-record-waits.js";
import type { HandedWaitKind } from "../src/work-record.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

// ADR-1085: an agent is called again only for what is new to it. Each scene that rests is beside the
// scenes that must still wake.

const later = (minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();
const UNTIL = later(600);
const RESET = later(60);
const KINDS = ["run", "time", "landed"] as const;
const COMMIT = "a".repeat(40);

function wait(room: Room, itemId: string, on: HandedWaitKind = "time") {
  const commit = on === "landed" ? { commit: COMMIT } : {};
  const input = { itemId, agent: haru, on, now: later(1), until: UNTIL, ...commit };
  expect(room.apply(handWait(room.ledger, input)).ok).toBe(true);
}

/** Haru's own record waits for work Juno did, which called it, and Haru then hands it a wait. */
function resultThenWait(on: HandedWaitKind = "time") {
  const room = new Room();
  const step = room.given(haru, juno, null, "the release");
  const move = room.assign(haru, haru, null, "count a day of it", [step]);
  const work = move.itemId!;
  room.calls();
  room.done(juno, step);
  expect(room.calls().toSorted()).toEqual([`haru:${step}`, `haru:${work}`].toSorted());
  wait(room, work, on);
  return { room, step, work };
}

describe("a result its waiting worker takes itself (ADR-1085)", () => {
  it.each(KINDS)("leaves the record to the %s wait, taken with done", (on) => {
    const { room, step, work } = resultThenWait(on);
    const { revision } = room.record(work);
    expect(room.done(haru, step, null, null, null).ok).toBe(true);
    expect(room.record(step).state).toBe("done");
    expect(room.record(work).revision).toBe(revision);
    expect(room.calls()).toEqual([]);
  });

  it("leaves it so when the end of a turn takes it", () => {
    const { room, step } = resultThenWait();
    room.end(haru, step);
    expect(room.record(step).state).toBe("done");
    expect(room.calls()).toEqual([]);
  });

  it("leaves it so for every one of several results taken in turn", () => {
    // pli_9c3ed322, 2026-12-28: a review and a fix under the record were taken one after the other,
    // and each called it again although it waited for the next evening.
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    const steps = [room.given(haru, juno, work, "fix"), room.given(haru, orin, work, "look")];
    room.calls();
    room.done(juno, steps[0]!);
    room.done(orin, steps[1]!);
    expect(room.calls()).toEqual([`haru:${work}`]);
    wait(room, work);
    for (const step of steps) room.done(haru, step, null, null, null);
    expect(steps.map((step) => room.record(step).state)).toEqual(["done", "done"]);
    expect(room.calls()).toEqual([]);
  });

  it("still wakes the record when its wait ends", () => {
    const { room, step, work } = resultThenWait();
    room.done(haru, step, null, null, null);
    room.apply(waitsRunOut(room.ledger, UNTIL));
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still calls a record without a wait", () => {
    const room = new Room();
    const step = room.given(haru, juno, null);
    const work = room.assign(haru, haru, null, "next", [step]).itemId!;
    room.calls();
    room.done(juno, step);
    room.calls();
    room.done(haru, step, null, null, null);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still calls once the wait ended", () => {
    const { room, step, work } = resultThenWait();
    room.apply(waitsRunOut(room.ledger, UNTIL));
    room.calls();
    room.done(haru, step, null, null, null);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still calls when somebody else takes the result", () => {
    const room = new Room();
    const step = room.given(yuna, juno, null, "the release");
    const work = room.assign(yuna, haru, null, "count a day of it", [step]).itemId!;
    room.calls();
    room.done(juno, step);
    room.calls();
    wait(room, work);
    room.done(yuna, step, null, null, null);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still calls when a result comes under the wait", () => {
    const room = new Room();
    const step = room.given(haru, juno, null);
    const work = room.assign(haru, haru, null, "next", [step]).itemId!;
    room.calls();
    wait(room, work);
    room.done(juno, step);
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("still calls when the work it waited for ends by the worker's own hand", () => {
    // The end is news to the record even when its worker made it: nobody told it before.
    const room = new Room();
    const step = room.given(haru, haru, null, "own step");
    const work = room.assign(haru, haru, null, "next", [step]).itemId!;
    room.calls();
    wait(room, work, "time");
    room.done(haru, step);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });
});

describe("a usage limit that ends a turn whose record waits (ADR-1085)", () => {
  const limit = (room: Room, itemId: string) =>
    room.end(haru, itemId, { ending: { kind: "limited", until: RESET } });

  it.each(KINDS)("leaves the record to its %s wait", (on) => {
    // pli_e0571b, 2026-12-28: a program was handed at 05:28:41Z, the limit came at 05:29:51Z, and
    // the record was called at the reset while the program ran.
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    room.calls();
    wait(room, work, on);
    limit(room, work);
    expect(room.calls(later(61))).toEqual([]);
  });

  it("wakes it when the wait ends, after the limit's reset", () => {
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    room.calls();
    wait(room, work, "run");
    limit(room, work);
    const exit = { exitCode: 0, signal: null };
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since: later(1), ended: "met", exit }));
    expect(room.calls(later(30))).toEqual([]);
    expect(room.calls(later(61))).toEqual([`haru:${work}`]);
  });

  it("still gives the work again when no wait was handed", () => {
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    room.calls();
    limit(room, work);
    expect(room.calls(later(61))).toEqual([`haru:${work}`]);
  });

  it("still gives it again when the call came after the wait", () => {
    // The turn began for work that ended under the wait and met the limit before it answered.
    const room = new Room();
    const step = room.given(yuna, juno, null);
    const work = room.assign(yuna, haru, null, "next", [step]).itemId!;
    room.calls();
    wait(room, work, "run");
    room.done(juno, step);
    expect(room.calls()).toContain(`haru:${work}`);
    limit(room, work);
    expect(room.calls(later(61))).toEqual([`haru:${work}`]);
  });

  it("still gives it again while a result under it is to be taken", () => {
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    const step = room.given(haru, juno, work);
    room.calls();
    room.done(juno, step);
    room.calls();
    wait(room, work, "run");
    limit(room, work);
    expect(room.calls(later(61))).toEqual([`haru:${work}`]);
  });

  it("still gives the owner's message again", () => {
    // The owner may have no answer yet: the turn handed a wait and met the limit before its words.
    const room = new Room();
    const work = room.owner(haru);
    wait(room, work, "run");
    limit(room, work);
    expect(room.calls(later(61))).toEqual([`haru:${work}`]);
  });
});

describe("an owner's message a turn for other work answered (ADR-1085)", () => {
  /** Haru works on Yuna's work while the owner writes to it; `messages` are the numbers. */
  function joined(messages = 1) {
    const room = new Room();
    const work = room.given(yuna, haru, null);
    room.calls();
    const root = room.owner(haru, false);
    for (let more = 1; more < messages; more += 1) room.owner(haru, false);
    const answered = [...room.ledger.messages.keys()];
    expect(answered).toHaveLength(messages);
    return { room, work, root, answered };
  }

  it("is not given again when its record waits", () => {
    for (const messages of [1, 4]) {
      const { room, work, root, answered } = joined(messages);
      wait(room, root);
      room.done(haru, work);
      room.end(haru, work, { answered });
      expect(room.record(root).urgent).toBe(false);
      expect(room.calls().filter((call) => call.endsWith(root))).toEqual([]);
    }
  });

  it("is not given again while work given out for it is open, and is when that ends", () => {
    const { room, work, root, answered } = joined();
    const step = room.given(haru, juno, root, "what the owner asked for");
    room.done(haru, work);
    room.end(haru, work, { answered });
    expect(room.calls().filter((call) => call.startsWith("haru"))).toEqual([]);
    room.done(juno, step);
    expect(room.calls()).toEqual([`haru:${root}`]);
  });

  it("is given again when nothing says what comes next, as after a turn it began", () => {
    const { room, work, root, answered } = joined();
    room.done(haru, work);
    room.end(haru, work, { answered });
    expect(room.record(root)).toMatchObject({ with: haru, again: true });
    expect(room.calls()).toContain(`haru:${root}`);
  });

  it("is given after the turn when the turn did not answer it", () => {
    const { room, work, root } = joined();
    wait(room, root);
    room.done(haru, work);
    room.end(haru, work);
    expect(room.calls()).toContain(`haru:${root}`);
  });

  // Orin (#2876): the end judged the record for the answered message and put its urgency out, and with
  // work under it open, the message nobody read waited for that work.
  it.each(["its record waits", "work under its record is open"])(
    "is given with another message the turn did not answer, while %s",
    (resting) => {
      for (const read of [0, 1]) {
        const { room, work, root, answered } = joined(2);
        if (resting === "its record waits") wait(room, root);
        else room.given(haru, juno, root, "what the first message asks");
        room.done(haru, work);
        room.end(haru, work, { answered: answered.slice(read, read + 1) });
        expect(room.record(root).urgent).toBe(true);
        expect(room.calls()).toContain(`haru:${root}`);
      }
    },
  );

  it("is not given again when only messages that were told before stand beside it", () => {
    const { room, work, root } = joined();
    room.done(haru, work);
    room.end(haru, work);
    expect(room.calls()).toContain(`haru:${root}`);
    const other = room.given(yuna, haru, null, "more");
    room.calls();
    wait(room, root);
    room.owner(haru, false);
    room.done(haru, other);
    room.end(haru, other, { answered: [...room.ledger.messages.keys()].slice(1) });
    expect(room.calls().filter((call) => call.endsWith(root))).toEqual([]);
  });

  // Orin (#2876): one revision says what a record was called for, so the later message covered it.
  it("is given when a limit ended the turn that read it, and a later turn answered the next one", () => {
    const { room, work, root, answered } = joined();
    room.given(haru, juno, root, "what the first message asks");
    room.end(haru, work, { answered, ending: { kind: "limited", until: RESET } });
    const again = room.pending(later(61)).find((call) => call.itemId === work)!;
    room.deliver(again);
    room.owner(haru, false);
    const second = [...room.ledger.messages.keys()].slice(1);
    room.done(haru, work);
    room.end(haru, work, { answered: second });
    expect(room.calls(later(62))).toContain(`haru:${root}`);
  });

  it.each(["limited", "failed", "cut_off", "interrupted"] as const)(
    "is given after a turn that ended %s",
    (kind) => {
      const { room, work, root, answered } = joined();
      wait(room, root);
      const ending = kind === "limited" ? { kind, until: RESET } : { kind };
      room.end(haru, work, { answered, ending });
      expect(room.calls(later(61))).toContain(`haru:${root}`);
    },
  );
});
