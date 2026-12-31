// The call a result wrote, once its worker took the result itself (pli_b5b512e1). A result that came
// while another agent still owed work wrote its call for later. A worker that took it in a running
// turn was then called with nothing new.
import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { WorkDraft } from "../src/work-record-draft.js";
import { dropWork } from "../src/work-record-drop.js";
import { workEnded } from "../src/work-record-links.js";
import { handedWaitEnded, handWait, waitForRecord } from "../src/work-record-waits.js";
import { at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const A = "a".repeat(40);
const later = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();

/** Haru's work in Haru's running turn, with Juno's half and Orin's half under it. */
function halves() {
  const room = new Room();
  const work = room.given(yuna, haru, room.owner(yuna), "fix the button");
  room.calls();
  const first = room.given(haru, juno, work, "one half");
  const second = room.given(haru, orin, work, "the other half");
  room.calls();
  const dropped = (itemId: string, by = haru) =>
    room.apply(dropWork(room.ledger, { by, itemId, aside: false, turnItemId: work }));
  return { room, work, first, second, dropped };
}

describe("a result its worker took before the call went out", () => {
  it("calls nobody once the worker drops what another agent still owed", () => {
    const { room, work, first, second, dropped } = halves();
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, work);
    dropped(second);
    expect(room.calls()).toEqual([]);
    // Nothing is left under the work, so the turn's end judges it as any other.
    room.end(haru, work);
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(room.ledger.causes.get(work)).toBe("again");
  });

  it("calls nobody once both results are taken and the worker ends its own last step", () => {
    const { room, work, first, second } = halves();
    const step = room.given(haru, haru, work, "a step");
    room.done(juno, first, A, null, first);
    room.done(orin, second, A, null, second);
    room.done(haru, first, null, null, work);
    room.done(haru, second, null, null, work);
    room.done(haru, step, A, null, work);
    expect(room.calls().filter((call) => call !== `haru:${step}`)).toEqual([]);
  });

  it("calls nobody for a result the worker dropped", () => {
    const { room, first, second, dropped } = halves();
    room.done(juno, first, A, null, first);
    dropped(first);
    dropped(second);
    expect(room.calls()).toEqual([]);
  });

  it("calls nobody when the running turn's end had already called for it", () => {
    const { room, work, first } = halves();
    room.done(juno, first, A, null, first);
    room.end(haru, work, { shown: [] });
    expect(room.record(work).urgent).toBe(true);
    room.done(haru, first, null, null, null);
    expect(room.calls()).toEqual([]);
    expect(room.record(work).urgent).toBe(false);
  });

  it("calls nobody again for what an earlier call told of", () => {
    const { room, work, first, second, dropped } = halves();
    room.drop(yuna, second);
    room.done(juno, first, A, null, first);
    expect(room.calls()).toEqual([`haru:${work}`]);
    room.done(haru, first, null, null, work);
    const third = room.given(haru, juno, work, "a third part");
    const fourth = room.given(haru, orin, work, "a fourth part");
    room.calls();
    room.done(juno, third, A, null, third);
    room.done(haru, third, null, null, work);
    dropped(fourth);
    expect(room.calls()).toEqual([]);
  });

  it("leaves the worker's handed wait alone, and that wait's end calls", () => {
    const { room, work, first, second } = halves();
    room.apply(
      handWait(room.ledger, { itemId: work, agent: haru, on: "time", now: at, until: later(60) }),
    );
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, null);
    room.drop(haru, second);
    room.calls();
    const wait = room.ledger.waits.get(work)!;
    expect(wait.ended).toBeNull();
    room.apply(
      handedWaitEnded(room.ledger, { itemId: work, since: wait.since, ended: "met", exit: null }),
    );
    expect(room.calls()).toEqual([`haru:${work}`]);
  });
});

describe("a call that brings more than the result its worker took", () => {
  it("still goes out for a result not taken yet", () => {
    const { room, work, first, second } = halves();
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, work);
    room.done(orin, second, A, null, second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still goes out for work somebody else dropped", () => {
    const { room, work, first, second, dropped } = halves();
    room.given(haru, haru, work, "a later step");
    room.calls();
    room.done(juno, first, A, null, first);
    room.drop(yuna, second);
    dropped(first);
    expect(room.record(work).callRevision).toBeGreaterThan(room.ledger.called.get(work)!);
  });

  it("still goes out for the end of a wait the worker handed Lervo", () => {
    const { room, work, first, second, dropped } = halves();
    room.apply(
      handWait(room.ledger, { itemId: work, agent: haru, on: "time", now: at, until: later(60) }),
    );
    const { since } = room.ledger.waits.get(work)!;
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit: null }));
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, work);
    dropped(second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  // Yuna takes Orin's result, so the work stays open after the wait for it is over (Nari, #3169).
  it.each(["ends a step of its own", "drops a step of its own", "takes another result"])(
    "still goes out for a result another agent takes, when the worker %s",
    (act) => {
      const room = new Room();
      const work = room.given(yuna, haru, room.owner(yuna), "release");
      const build = room.given(yuna, orin, null, "build");
      room.calls();
      room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: build }));
      const part = room.given(haru, juno, work, "a part");
      room.calls();
      room.done(juno, part, A, null, part);
      room.done(orin, build, A, null, build);
      if (act === "takes another result") room.done(haru, part, null, null, work);
      else {
        const step = room.given(haru, haru, work, "a step");
        if (act === "ends a step of its own") room.done(haru, step, A, null, work);
        else
          room.apply(
            dropWork(room.ledger, { by: haru, itemId: step, aside: false, turnItemId: work }),
          );
      }
      room.end(haru, work);
      expect(workEnded(room.record(build)) && room.record(build).state === "open").toBe(true);
      expect(room.calls()).toContain(`haru:${work}`);
      expect(room.ledger.causes.get(work)).toBe("ready");
    },
  );

  it("still goes out for a push that landed", () => {
    const { room, work, first, second, dropped } = halves();
    const draft = new WorkDraft(room.ledger, haru);
    const { revision } = draft.change(work, "ready", {}, true);
    const head = { commit: A, ref: "refs/heads/fix" };
    draft.add({
      type: "plan.work.pushed",
      payload: { itemId: work, ...head, landedRevision: revision, occurredAt: at },
    });
    room.apply(draft.move(work));
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, work);
    dropped(second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("still goes out for an answer that came before the result", () => {
    const { room, work, first, second, dropped } = halves();
    room.ask(haru, work, yuna);
    room.calls();
    room.apply(returnWork(room.ledger, { itemId: work, by: yuna, commit: null }));
    expect(room.record(work).with).toEqual(haru);
    room.done(juno, first, A, null, first);
    room.done(haru, first, null, null, null);
    dropped(second);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });
});

describe("the call a result writes while another agent still owes work", () => {
  it("is ready, and clears that the worker was called again", () => {
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna), "fix the button");
    room.calls();
    room.end(haru, work);
    room.calls();
    expect(room.record(work).again).toBe(true);
    const first = room.given(haru, juno, work, "one half");
    room.given(haru, orin, work, "the other half");
    room.calls();
    room.done(juno, first, A, null, first);
    expect(room.record(work).again).toBe(false);
    expect(room.ledger.causes.get(work)).toBe("ready");
    expect(room.ledger.causedBy.get(work)).toEqual(juno);
  });
});
