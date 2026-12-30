import { describe, expect, it } from "vitest";

import { knownToCalledTurn } from "../src/work-record-calls.js";
import {
  backgroundWorkEnded,
  handedWaitEnded,
  handWait,
  heldRunWaits,
  heldWait,
  MAXIMUM_HANDED_WAIT_HOURS,
  MAXIMUM_WAITS,
  nextWaitEnd,
  RUN_WAIT_GRACE_SECONDS,
  waitForBackground,
  waitForRecord,
  waitsRunOut,
} from "../src/work-record-waits.js";
import { heldHandedWaits } from "../src/work-record-waits-shown.js";
import { at, haru, juno, Room, yuna } from "./work-record-fixture.js";

const later = (minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();

/** Yuna gives Haru work; Haru's call is taken, and at +1 minute it hands Lervo a wait. */
function handed(on: "run" | "time", hours = 2) {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, haru, root);
  room.calls();
  const since = later(1);
  const until = later(1 + hours * 60);
  const move = room.apply(
    handWait(room.ledger, { itemId: work, agent: haru, on, now: since, until }),
  );
  return { room, root, work, since, until, move };
}

describe("a wait the agent hands Lervo (ADR-0730)", () => {
  it("holds the record with its worker and calls nobody", () => {
    const { room, work, until, move } = handed("run");
    expect(move.ok).toBe(true);
    expect(heldWait(room.ledger, work)).toMatchObject({ agent: haru, on: "run", until, count: 0 });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([]);
  });

  it("holds through every end of the worker's turn, and rule 2 does not judge it", () => {
    for (const kind of ["normal", "failed", "interrupted", "cut_off"] as const) {
      const { room, work } = handed("run");
      room.end(haru, work, { ending: { kind } });
      room.end(haru, work, { ending: { kind } });
      expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
      expect(room.record(work)).toMatchObject({ with: haru, again: false });
      expect(room.calls()).toEqual([]);
    }
  });

  it("wakes the worker once with the program's exit when it is met", () => {
    const { room, work, since } = handed("run");
    const exit = { exitCode: 3, signal: null };
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit }));
    const record = room.record(work);
    expect(record).toMatchObject({ with: haru, again: false });
    expect(room.ledger.waits.get(work)).toMatchObject({
      ended: "met",
      exit,
      endedAt: record.revision,
    });
    expect(room.calls()).toEqual([`haru:${work}`]);
    // The same end written again, as by the core after the runner, changes nothing.
    expect(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit })).toMatchObject(
      { ok: true, events: [] },
    );
  });

  it("wakes the worker while work under the record is still open", () => {
    // pli_d9c61bb4: on 2026-12-07 Sena's release record had its own open step under it, and four
    // ends of waits Sena handed Lervo (17:06 to 21:31) each made the record ready and called nobody.
    for (const on of ["run", "time"] as const) {
      const { room, work, since, until } = handed(on);
      room.given(haru, haru, work, "a step of the release");
      room.calls();
      if (on === "run")
        room.apply(
          handedWaitEnded(room.ledger, {
            itemId: work,
            since,
            ended: "met",
            exit: { exitCode: 0, signal: null },
          }),
        );
      else room.apply(waitsRunOut(room.ledger, until));
      expect(room.calls()).toEqual([`haru:${work}`]);
      // Called once: the open step under it holds the record again after that.
      room.end(haru, work);
      expect(room.calls()).toEqual([]);
    }
  });

  it("leaves the end of the core's own wait to the open work under the record", () => {
    // Only a wait the worker handed Lervo wakes it past open work; the core's own wait for
    // background work still waits for the step under the record (pli_f0455bad).
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.calls();
    room.apply({
      ok: true,
      itemId: work,
      events: waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(1) }),
    });
    room.given(haru, haru, work, "a step of the release");
    room.calls();
    room.apply(backgroundWorkEnded(room.ledger, haru, null));
    expect(room.calls()).toEqual([]);
  });

  it("wakes the worker once at the time it handed", () => {
    const { room, work, until } = handed("time");
    expect(nextWaitEnd(room.ledger)).toBe(until);
    expect(waitsRunOut(room.ledger, later(60))).toMatchObject({ ok: true, events: [] });
    room.apply(waitsRunOut(room.ledger, until));
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "met", exit: null });
    expect(room.record(work)).toMatchObject({ with: haru, again: false });
    expect(room.calls()).toEqual([`haru:${work}`]);
    expect(nextWaitEnd(room.ledger)).toBeNull();
  });

  it("leaves a run wait's deadline to its runner, and to the core a minute after it", () => {
    const { room, work, until } = handed("run");
    const grace = new Date(Date.parse(until) + RUN_WAIT_GRACE_SECONDS * 1000).toISOString();
    expect(nextWaitEnd(room.ledger)).toBe(grace);
    expect(waitsRunOut(room.ledger, grace)).toMatchObject({ ok: true, events: [] });
    expect(heldRunWaits(room.ledger)).toEqual([
      { itemId: work, agent: haru, since: later(1), until },
    ]);
  });

  it("says when it timed out or its end could not be seen, and calls the worker once", () => {
    for (const ended of ["timeout", "lost"] as const) {
      const { room, work, since } = handed("run");
      const exit = ended === "timeout" ? { exitCode: null, signal: "SIGTERM" } : null;
      room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended, exit }));
      expect(room.ledger.waits.get(work)).toMatchObject({ ended, exit });
      expect(room.record(work)).toMatchObject({ with: haru, again: false });
      expect(room.calls()).toEqual([`haru:${work}`]);
    }
  });

  it("is neither replaced nor ended by the core's own wait for background work", () => {
    const { room, work } = handed("run");
    expect(waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(2) })).toEqual(
      [],
    );
    room.apply(backgroundWorkEnded(room.ledger, haru, null));
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
    expect(room.calls()).toEqual([]);
  });

  it("keeps holding after a later call on the record reaches the worker", () => {
    const { room, work } = handed("run");
    const record = room.record(work);
    room.deliver({ itemId: work, revision: record.revision + 1, agent: haru });
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
  });

  // pli_92c3e805: Juno ended the work its record waited for, which made that record ready and
  // called Juno; in the same turn Juno handed the record a run wait, and the call still woke Juno
  // when the turn ended (event 232887), two minutes into a two-hour watch.
  /** Haru's record waits for other work of Haru's, and Haru has just ended it, which calls Haru. */
  function readiedByHaru() {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const before = room.given(yuna, haru, root);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    room.calls();
    room.done(haru, before, null, null, before);
    return { room, work };
  }

  it("holds back a call the worker's own move made before it handed the wait", () => {
    const { room, work } = readiedByHaru();
    const { callRevision } = room.record(work);
    expect(room.pending().map(({ itemId }) => itemId)).toContain(work);
    const since = later(1);
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: since,
        until: later(120),
      }),
    );
    expect(room.record(work).callRevision).toBe(callRevision);
    expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
    const exit = { exitCode: 0, signal: null };
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit }));
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  // pli_320abd04: Juno handed a record a CI watch and then took the review under it. That move of
  // Juno's own readied the record and called Juno, though the watch still ran.
  /** Haru's record holds a wait when the work it waits for, held by `by`, ends. */
  function readiedUnderWait(by: typeof haru, on: "run" | "time" | "landed") {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const before = room.given(yuna, by, root);
    room.calls();
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    const since = later(1);
    const commit = on === "landed" ? { commit: "a".repeat(40) } : {};
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on,
        now: since,
        until: later(120),
        ...commit,
      }),
    );
    room.done(by, before, null, null, before);
    return { room, work, since };
  }

  it.each(["run", "landed"] as const)(
    "makes no call for the worker's own move while its %s wait holds, and calls at its end",
    (on) => {
      const { room, work, since } = readiedUnderWait(haru, on);
      expect(heldWait(room.ledger, work)).toMatchObject({ on });
      expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
      const exit = { exitCode: 0, signal: null };
      room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit }));
      expect(room.calls()).toEqual([`haru:${work}`]);
    },
  );

  it("still calls under a live wait for another party's move, and for its own under a time", () => {
    for (const [by, on] of [
      [juno, "run"],
      [haru, "time"],
    ] as const) {
      const { room, work } = readiedUnderWait(by, on);
      expect(room.calls()).toContain(`haru:${work}`);
    }
  });

  it("keeps another party's undelivered call when the worker's own move follows it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const [first, last] = [room.given(yuna, juno, root), room.given(yuna, haru, root)];
    room.calls();
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: first }));
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: later(1),
        until: later(120),
      }),
    );
    room.done(juno, first, null, null, first);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: last }));
    room.done(haru, last, null, null, last);
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("still calls for the worker's own move when another party's result waits under the record", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const before = room.given(yuna, haru, root);
    // Taken before the step is given, so no call is left to deliver but the one of Haru's own move.
    room.calls();
    const under = room.given(haru, juno, work);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: later(1),
        until: later(120),
      }),
    );
    room.done(juno, under, "a".repeat(40), null, under);
    // Juno's result calls beside Haru's own open step (ADR-1127); Haru's own move calls again.
    expect(room.calls()).toContain(`haru:${work}`);
    room.done(haru, before, null, null, before);
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("leaves that call to the core's own wait, which no agent handed", () => {
    const { room, work } = readiedByHaru();
    room.apply({
      ok: true,
      itemId: work,
      events: waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(1) }),
    });
    expect(heldWait(room.ledger, work)).toMatchObject({ on: null });
    expect(room.calls()).toContain(`haru:${work}`);
  });

  /** Haru's record waits for work Haru gave Juno, and Juno has just ended it, which calls Haru. */
  function readiedByJuno() {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const before = room.given(haru, juno, work);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    room.calls();
    room.done(juno, before, null, null, before);
    return { room, work };
  }

  it("still delivers a call another party's move made before the wait", () => {
    const { room, work } = readiedByJuno();
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: later(1),
        until: later(120),
      }),
    );
    expect(room.calls()).toContain(`haru:${work}`);
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
  });

  it("still delivers another party's call after a later change of the worker's that calls nobody", () => {
    const { room, work } = readiedByJuno();
    // A later change of Haru's own that calls nobody: the record's last author is Haru, but the
    // call was Juno's.
    const record = room.record(work);
    room.apply({
      ok: true,
      itemId: work,
      events: [
        {
          type: "plan.work.changed",
          payload: {
            record: { ...record, revision: record.revision + 1 },
            cause: "added",
            by: haru,
          },
        },
      ],
    });
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: later(1),
        until: later(120),
      }),
    );
    expect(room.calls()).toContain(`haru:${work}`);
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
  });

  it("still delivers a call made after the wait was handed", () => {
    const { room, work } = handed("run");
    const record = room.record(work);
    room.apply({
      ok: true,
      itemId: work,
      events: [
        {
          type: "plan.work.changed",
          payload: {
            record: { ...record, revision: record.revision + 1, callRevision: record.revision + 1 },
            cause: "ready",
            by: haru,
          },
        },
      ],
    });
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  /**
   * Haru's record waits for other work of Haru's, and Haru gave work under it to `by`, who ends it.
   * Then Haru ends the work the record waited for, which calls Haru, and hands the record a wait.
   * Work Haru gave itself closes when it ends, so only another party's result is shown with the call.
   */
  function readiedWithResultUnder(by: typeof haru) {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const before = room.given(yuna, haru, root);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    const under = room.given(haru, by, work);
    room.calls();
    room.done(by, under, "a".repeat(40), null, under);
    room.done(haru, before, null, null, before);
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "run",
        now: later(1),
        until: later(120),
      }),
    );
    return { room, work };
  }

  // Bora, #1459: Juno's result under the record calls nobody itself and rides on Haru's own call,
  // so holding that call back kept Juno's result from Haru until the wait ended.
  it("still delivers the worker's own call when another party's result rides on it", () => {
    const { room, work } = readiedWithResultUnder(juno);
    expect(room.calls()).toContain(`haru:${work}`);
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run" });
  });

  it("still holds back the worker's own call when the work it ended under the record was its own", () => {
    const { room, work } = readiedWithResultUnder(haru);
    expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
  });

  // pli_92c3e805 with pli_d9c61bb4: on 2026-12-08 Juno's check watch ended at 01:23:34Z (event
  // 234153) as Juno pushed a new head, and at 01:24:02Z Juno handed a new watch at the same revision;
  // the old end still called Juno once the turn ended (event 234245).
  it("lets a new wait answer the end of the last one, with or without work open under it", () => {
    for (const stepUnder of [false, true]) {
      const { room, work, since } = handed("run");
      if (stepUnder) room.given(haru, haru, work, "a step of the release");
      room.calls();
      const exit = { exitCode: 1, signal: null };
      room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit }));
      expect(room.pending().map(({ itemId }) => itemId)).toContain(work);
      const next = later(2);
      room.apply(
        handWait(room.ledger, {
          itemId: work,
          agent: haru,
          on: "run",
          now: next,
          until: later(92),
        }),
      );
      expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
      room.apply(
        handedWaitEnded(room.ledger, {
          itemId: work,
          since: next,
          ended: "met",
          exit: { exitCode: 0, signal: null },
        }),
      );
      expect(room.calls()).toEqual([`haru:${work}`]);
    }
  });

  // pli_4dd7024c: on 2026-12-23 Noel's time wait ended at 00:10:00Z, Noel made the record wait for
  // another at 00:20:02Z in the turn that ran, and the old end still called Noel at 00:23:32Z.
  /** Haru's handed wait has ended and calls Haru; `before` is other open work of Haru's. */
  function endedWait(on: "run" | "time", waitsAlready = false) {
    const { room, root, work, since, until } = handed(on);
    const before = room.given(yuna, haru, root, "other work");
    if (waitsAlready)
      room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    room.calls();
    const exit = { exitCode: 0, signal: null };
    room.apply(
      on === "run"
        ? handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit })
        : waitsRunOut(room.ledger, until),
    );
    expect(room.pending().map(({ itemId }) => itemId)).toContain(work);
    return { room, work, before };
  }

  it("lets a wait for another record answer the end of the last one, and calls when it ends", () => {
    for (const on of ["run", "time"] as const)
      for (const waitsAlready of [false, true]) {
        const { room, work, before } = endedWait(on, waitsAlready);
        room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
        expect(room.record(work).after).toEqual([before]);
        expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
        room.done(haru, before, null, null, before);
        expect(room.calls().filter((call) => call.endsWith(work))).toEqual([`haru:${work}`]);
      }
  });

  it("still calls for the end of a wait after another party's change that calls nobody", () => {
    const { room, work } = endedWait("time", true);
    const record = room.record(work);
    for (const [cause, by] of [
      ["added", haru],
      ["waits_for", yuna],
    ] as const)
      room.apply({
        ok: true,
        itemId: work,
        events: [
          {
            type: "plan.work.changed",
            payload: {
              record: { ...record, revision: room.record(work).revision + 1 },
              cause,
              by,
            },
          },
        ],
      });
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("still delivers the end of a wait that another party's result rides on", () => {
    const { room, root, work, since } = handed("run");
    const under = room.given(haru, juno, work);
    const before = room.given(yuna, haru, root, "other work");
    room.calls();
    room.done(juno, under, "a".repeat(40), null, under);
    room.calls();
    const exit = { exitCode: 0, signal: null };
    room.apply(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit }));
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    expect(room.calls()).toContain(`haru:${work}`);
  });

  // pli_ef4d5cad (Orin, #2102): the result moved the record's call past the end, and the step still
  // open then held both back.
  it("still calls for an untold end after a result under the record and with a step open", () => {
    for (const on of ["run", "time"] as const) {
      const { room, work } = endedWait(on);
      const under = room.given(haru, juno, work);
      room.done(juno, under, "a".repeat(40), null, under);
      const open = room.given(haru, juno, work, "a step still open");
      const end = room.ledger.waits.get(work)?.endedAt;
      expect(room.record(work).callRevision).toBeGreaterThan(end!);
      expect(room.pending().map(({ itemId }) => itemId)).toContain(work);
      expect(room.shown(work).map(({ itemId }) => itemId)).toEqual([under]);
      // Its worker's answer to the end does not cover the result, which it may not have seen.
      room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: open }));
      expect(room.calls()).toContain(`haru:${work}`);
      // Told once: the open step holds the record as before.
      expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
    }
  });

  it("lets `--for` answer an end that the worker's own step ended after", () => {
    const { room, work, before } = endedWait("time");
    const step = room.given(haru, haru, work, "its own step");
    room.done(haru, step);
    const end = room.ledger.waits.get(work)?.endedAt;
    expect(room.record(work).callRevision).toBeGreaterThan(end!);
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    expect(room.calls().filter((call) => call.endsWith(work))).toEqual([]);
    room.done(haru, before, null, null, before);
    expect(room.calls().filter((call) => call.endsWith(work))).toEqual([`haru:${work}`]);
  });

  // pli_496fcaef: what made the record urgent may have come before the end and be untold.
  it("still calls an urgent record whose worker answered the end with `--for`", () => {
    const { room, root, work, until } = handed("time");
    const before = room.given(yuna, haru, root, "other work");
    const record = room.record(work);
    const revision = record.revision + 1;
    room.apply({
      ok: true,
      itemId: work,
      events: [
        {
          type: "plan.work.changed",
          payload: {
            record: { ...record, revision, callRevision: revision, urgent: true },
            cause: "problem",
            by: juno,
          },
        },
      ],
    });
    room.apply(waitsRunOut(room.ledger, until));
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    expect(room.record(work)).toMatchObject({ urgent: true, after: [before] });
    expect(room.calls()).toContain(`haru:${work}`);
  });

  it("answers one end only: a later handed wait's end calls again while the record is open", () => {
    const { room, work, before } = endedWait("time");
    room.apply(waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }));
    const since = later(130);
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "time",
        now: since,
        until: later(140),
      }),
    );
    room.apply(waitsRunOut(room.ledger, later(140)));
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("writes nothing when the record already waits and no wait's end calls its worker", () => {
    const { room, work, before } = endedWait("time", true);
    room.calls();
    expect(
      waitForRecord(room.ledger, { itemId: work, agent: haru, forItemId: before }),
    ).toMatchObject({ ok: true, events: [] });
  });

  it("ends for good when the record leaves the worker; its late end changes nothing", () => {
    const { room, work, since } = handed("run");
    room.done(haru, work);
    expect(heldWait(room.ledger, work)).toBeNull();
    expect(room.ledger.waits.get(work)).toMatchObject({ ended: "left" });
    room.calls();
    const exit = { exitCode: 0, signal: null };
    expect(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit })).toMatchObject(
      { ok: true, events: [] },
    );
    expect(heldRunWaits(room.ledger)).toEqual([]);
  });

  it("is replaced by a new one, and the end of the old one changes nothing", () => {
    const { room, work, since } = handed("run");
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "time",
        now: later(5),
        until: later(30),
      }),
    );
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "time", since: later(5) });
    const exit = { exitCode: 0, signal: null };
    expect(handedWaitEnded(room.ledger, { itemId: work, since, ended: "met", exit })).toMatchObject(
      { ok: true, events: [] },
    );
    expect(room.calls()).toEqual([]);
  });

  it("replaces the core's own wait, and does not count toward its bound", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.calls();
    room.apply({
      ok: true,
      itemId: work,
      events: waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(1) }),
    });
    room.apply(
      handWait(room.ledger, {
        itemId: work,
        agent: haru,
        on: "time",
        now: later(2),
        until: later(30),
      }),
    );
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "time", count: 1 });
    for (let n = 0; n < MAXIMUM_WAITS + 1; n += 1)
      room.apply(
        handWait(room.ledger, {
          itemId: work,
          agent: haru,
          on: "run",
          now: later(3 + n),
          until: later(60),
        }),
      );
    expect(heldWait(room.ledger, work)).toMatchObject({ on: "run", count: 1 });
  });

  it("is refused on a record that is not the caller's move as its worker", () => {
    const { room, work } = handed("run");
    const input = { itemId: work, on: "run", now: later(2), until: later(60) } as const;
    expect(handWait(room.ledger, { ...input, agent: juno })).toMatchObject({
      ok: false,
      code: "work_not_yours",
    });
    room.done(haru, work);
    expect(handWait(room.ledger, { ...input, agent: haru })).toMatchObject({ ok: false });
  });

  it("is refused past its longest time", () => {
    const { room, work } = handed("time");
    const now = later(2);
    const until = new Date(
      Date.parse(now) + MAXIMUM_HANDED_WAIT_HOURS * 3_600_000 + 60_000,
    ).toISOString();
    expect(() =>
      handWait(room.ledger, { itemId: work, agent: haru, on: "run", now, until }),
    ).toThrow(/24 hours/u);
  });
});

// pli_a023dbaf: on 2026-12-17 Noel's landed wait ended at 11:25Z while Noel's turns ran; the end,
// written in Noel's name, was read as a change Noel's turn knew and reached Noel only at 14:02Z.
describe("whether a running turn knows the change that calls its agent", () => {
  it("knows the agent's own change, but not the end of a wait it handed Lervo", () => {
    for (const on of ["run", "time"] as const) {
      const { room, work, since, until } = handed(on);
      const step = room.given(haru, haru, work, "a step of its own");
      expect(knownToCalledTurn(room.ledger, { itemId: step, agent: haru })).toBe(true);
      room.apply(
        on === "run"
          ? handedWaitEnded(room.ledger, {
              itemId: work,
              since,
              ended: "met",
              exit: { exitCode: 0, signal: null },
            })
          : waitsRunOut(room.ledger, until),
      );
      expect(room.ledger.causedBy.get(work)).toEqual(haru);
      expect(knownToCalledTurn(room.ledger, { itemId: work, agent: haru })).toBe(false);
    }
  });

  it("does not know the end of the core's own wait: run out, or what the session started ended", () => {
    for (const end of ["run out", "watch"] as const) {
      const room = new Room();
      const root = room.owner(yuna);
      const work = room.given(yuna, haru, root);
      // A step of Haru's own under other work, so nothing under the waiting record is open.
      const other = room.given(yuna, haru, root, "other work");
      room.calls();
      room.apply({
        ok: true,
        itemId: work,
        events: waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(1) }),
      });
      const step = room.given(haru, haru, other, "a step of its own");
      expect(knownToCalledTurn(room.ledger, { itemId: step, agent: haru })).toBe(true);
      room.apply(
        end === "run out"
          ? waitsRunOut(room.ledger, nextWaitEnd(room.ledger)!)
          : backgroundWorkEnded(room.ledger, haru, step),
      );
      expect(room.ledger.waits.get(work), end).toMatchObject({
        on: null,
        ended: end === "watch" ? "watch" : "timeout",
      });
      expect(room.ledger.causedBy.get(work), end).toEqual(haru);
      expect(knownToCalledTurn(room.ledger, { itemId: work, agent: haru }), end).toBe(false);
    }
  });

  it("still knows the agent's own change that calls it after a wait on the record ended", () => {
    // Orin's probe on #1757 (pli_3c77a36f): the wait's end is one revision, not every later one.
    const { room, work, since } = handed("run");
    room.apply(
      handedWaitEnded(room.ledger, {
        itemId: work,
        since,
        ended: "met",
        exit: { exitCode: 0, signal: null },
      }),
    );
    room.calls();
    const step = room.given(haru, haru, work, "a step of its own");
    room.calls();
    room.done(haru, step, "d".repeat(40), null, step);
    const record = room.record(work);
    expect(room.ledger.waits.get(work)?.endedAt).toBeLessThan(record.callRevision);
    expect(room.ledger.causedBy.get(work)).toEqual(haru);
    expect(knownToCalledTurn(room.ledger, { itemId: work, agent: haru })).toBe(true);
  });

  it("does not know another party's change", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(knownToCalledTurn(room.ledger, { itemId: work, agent: haru })).toBe(false);
    expect(knownToCalledTurn(room.ledger, { itemId: work, agent: yuna })).toBe(true);
  });
});

describe("the waits a surface shows", () => {
  it("names every handed wait that holds with its record, the earliest deadline first", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const long = room.given(yuna, haru, root, "Watch the checks");
    const short = room.given(yuna, haru, root, "Look at the memory again");
    room.calls();
    const hand = (itemId: string, on: "run" | "time", hours: number) =>
      room.apply(
        handWait(room.ledger, {
          itemId,
          agent: haru,
          on,
          now: later(1),
          until: later(1 + hours * 60),
        }),
      );
    hand(long, "run", 3);
    hand(short, "time", 1);
    expect(heldHandedWaits(room.ledger)).toEqual([
      {
        itemId: short,
        title: room.record(short).title,
        agent: haru,
        on: "time",
        since: later(1),
        until: later(61),
      },
      {
        itemId: long,
        title: room.record(long).title,
        agent: haru,
        on: "run",
        since: later(1),
        until: later(181),
      },
    ]);
    const exit = { exitCode: 0, signal: null };
    room.apply(handedWaitEnded(room.ledger, { itemId: long, since: later(1), ended: "met", exit }));
    expect(heldHandedWaits(room.ledger).map(({ itemId }) => itemId)).toEqual([short]);
  });

  it("leaves out the core's own wait, whose work the provider reports itself", () => {
    const room = new Room();
    const work = room.given(yuna, haru, room.owner(yuna));
    room.calls();
    room.apply({
      ok: true,
      itemId: work,
      events: waitForBackground(room.ledger, { itemId: work, agent: haru, now: later(1) }),
    });
    expect(heldWait(room.ledger, work)).not.toBeNull();
    expect(heldHandedWaits(room.ledger)).toEqual([]);
  });
});
