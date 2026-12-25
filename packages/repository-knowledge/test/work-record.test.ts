import { describe, expect, it } from "vitest";

import { foldWorkLedger, OWNER, type WorkChange } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

describe("two owners never hold one record (ADR-0700)", () => {
  it("applies only the first of two changes made from the same copy", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const copy = room.record(work);
    const change = (worker: typeof orin): WorkChange => ({
      record: { ...copy, revision: copy.revision + 1, worker, with: worker },
      cause: "assigned",
      by: yuna,
    });
    const ledger = foldWorkLedger(
      [
        { type: "plan.work.changed", payload: change(orin) },
        { type: "plan.work.changed", payload: change(haru) },
      ],
      room.ledger,
    );
    expect(ledger.records.get(work)!.worker).toEqual(orin);
  });

  it("never changes a record that has ended, whatever arrives later", () => {
    const room = new Room();
    const root = room.owner(yuna);
    room.done(yuna, root);
    const ended = room.record(root);
    const late: WorkChange = {
      record: { ...ended, revision: ended.revision + 1, state: "open", with: juno, worker: juno },
      cause: "handed",
      by: yuna,
    };
    const ledger = foldWorkLedger([{ type: "plan.work.changed", payload: late }], room.ledger);
    expect(ledger.records.get(root)).toEqual(ended);
  });

  // pli_77e9d35f: the agent's other conversation may give the result, but the record stays with
  // the conversation that holds it, and another agent's conversation is refused.
  it("keeps the record with its conversation when the agent's other one finishes it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    expect(room.done(agent("yuna", "wsp_other"), work)).toMatchObject({ code: "work_not_yours" });
    expect(room.done(agent("juno", "wsp_other"), work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ worker: juno });
  });

  it("makes one record of an identical request, and two of a nearly identical one", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const { title, doneWhen } = room.record(work);
    const request = {
      by: yuna,
      to: juno,
      parentId: root,
      after: [],
      now: "2026-12-02T10:00:01Z",
    };
    const same = room.assignExact({ ...request, title, doneWhen });
    expect(same).toMatchObject({ ok: true, itemId: work, events: [] });
    const near = room.assignExact({ ...request, title: `${title}.`, doneWhen });
    expect(near.ok && near.itemId).not.toBe(work);
  });
});

describe("nobody waits for each other (ADR-0700)", () => {
  it("refuses work given to anyone above, in any of their conversations", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.given(juno, orin, work);
    expect(room.assign(orin, juno, review)).toMatchObject({ code: "work_upward" });
    expect(room.assign(orin, yuna, review)).toMatchObject({ code: "work_upward" });
    expect(room.assign(orin, agent("yuna", "wsp_other"), review)).toMatchObject({
      code: "work_upward",
    });
    expect(room.assign(orin, haru, review).ok).toBe(true);
  });

  it("refuses a wait that would close a circle, and names it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const first = room.given(yuna, juno, root);
    const second = room.assign(yuna, haru, root, "second", [first]);
    expect(second.ok).toBe(true);
    const secondId = second.ok ? second.itemId! : "";
    const below = room.assign(juno, orin, first, "third", [secondId]);
    expect(below).toMatchObject({ code: "work_circle" });
  });
});

describe("no work disappears (ADR-0700)", () => {
  it("keeps the owner's work open until the agent says it is done", () => {
    const room = new Room();
    const root = room.owner(yuna);
    expect(room.calls()).toEqual([]);
    room.end(yuna, root);
    expect(room.record(root)).toMatchObject({ state: "open", with: yuna, again: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.end(yuna, root);
    expect(room.record(root)).toMatchObject({ state: "open", with: OWNER });
    expect(room.calls()).toEqual([]);
  });

  it("spends one turn on a short answer", () => {
    const room = new Room();
    const root = room.owner(yuna);
    room.done(yuna, root);
    room.end(yuna, root);
    expect(room.record(root).state).toBe("done");
    expect(room.calls()).toEqual([]);
  });

  it("adds the owner's next message to the open work", () => {
    const room = new Room();
    const root = room.owner(yuna);
    expect(room.owner(yuna)).toBe(root);
    expect(room.record(root).with).toEqual(yuna);
  });

  it("still gives the owner's message its turn when it came during other work", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    const message = room.owner(juno, false);
    room.done(juno, work);
    room.end(juno, work);
    expect(room.calls()).toContain(`juno:${message}`);
  });

  it("gives work that stopped once more, then one step up, to the owner's list at the top", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.given(juno, orin, work);
    room.end(yuna, root);
    room.end(juno, work);
    expect(room.calls()).toEqual([`orin:${review}`]);
    room.end(orin, review);
    expect(room.calls()).toEqual([`orin:${review}`]);
    room.end(orin, review);
    expect(room.record(review).with).toEqual(juno);
    expect(room.calls()).toEqual([`juno:${review}`]);
    room.end(juno, review);
    expect(room.record(review).with).toEqual(yuna);
    expect(room.calls()).toEqual([`yuna:${review}`]);
    room.end(yuna, review);
    expect(room.record(review).with).toEqual(OWNER);
    expect(room.calls()).toEqual([]);
  });

  it("goes on with the same agent while it brings commits that change files", () => {
    const room = new Room();
    const root = room.owner(yuna);
    for (let turn = 0; turn < 5; turn += 1) {
      room.end(yuna, root, { changedFiles: true });
      expect(room.calls()).toEqual([`yuna:${root}`]);
    }
    room.end(yuna, root);
    expect(room.record(root).with).toEqual(yuna);
    room.calls();
    room.end(yuna, root);
    expect(room.record(root).with).toEqual(OWNER);
  });

  it("sends work up after a second end nobody could read, and says why (pli_16a8adf0)", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.end(juno, work, { changedFiles: null });
    expect(room.record(work)).toMatchObject({ with: juno, again: true });
    expect(room.calls()).toEqual([`juno:${work}`]);
    // Kept with its worker, it would rest where nothing calls it (Orin, pli_b3d62b3b).
    room.end(juno, work, { changedFiles: null });
    expect(room.record(work)).toMatchObject({ with: yuna, again: false });
    expect(room.ledger.causes.get(work)).toBe("unread");
    expect(room.calls()).toEqual([`yuna:${work}`]);
  });

  it("sends a failed end up by what it is, whatever was read", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.end(juno, work, { changedFiles: null });
    room.calls();
    room.end(juno, work, { changedFiles: null, ending: { kind: "failed" } });
    expect(room.record(work).with).toEqual(yuna);
    expect(room.ledger.causes.get(work)).toBe("up");
  });

  it("sends work up once a read says its worker brought nothing again", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.end(juno, work, { changedFiles: null });
    expect(room.calls()).toEqual([`juno:${work}`]);
    room.end(juno, work, { changedFiles: false });
    expect(room.record(work).with).toEqual(yuna);
    expect(room.ledger.causes.get(work)).toBe("up");
  });

  it("waits while work under it is open and calls once with every result", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const one = room.given(yuna, juno, root);
    const two = room.given(yuna, haru, root);
    room.end(yuna, root);
    expect(room.record(root)).toMatchObject({ with: yuna, again: false });
    expect(room.calls()).toEqual([`juno:${one}`, `haru:${two}`]);
    room.done(juno, one);
    expect(room.calls()).toEqual([]);
    room.done(haru, two);
    expect(room.calls()).toEqual([`yuna:${root}`]);
  });

  it("calls at once for a problem, and for the rest when all have ended", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const one = room.given(yuna, juno, root);
    const two = room.given(yuna, haru, root);
    room.end(yuna, root);
    room.calls();
    room.done(juno, one, null, "problem");
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.end(yuna, root);
    expect(room.record(one).state).toBe("done");
    expect(room.record(root)).toMatchObject({ with: yuna, again: false, urgent: false });
    room.done(haru, two);
    expect(room.calls()).toEqual([`yuna:${root}`]);
  });

  it("closes a result only when the requester's turn ended normally and had seen it", () => {
    for (const kind of ["failed", "interrupted", "cut_off"] as const) {
      const room = new Room();
      const root = room.owner(yuna);
      const work = room.given(yuna, juno, root);
      room.end(yuna, root);
      room.calls();
      room.done(juno, work);
      room.calls();
      room.end(yuna, root, { ending: { kind } });
      expect(room.record(work).state).toBe("open");
      expect(room.record(root).state).toBe("open");
    }
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const shown = room.shown(root);
    room.done(juno, work);
    room.end(yuna, root, { shown });
    expect(room.record(work).state).toBe("open");
    expect(room.calls()).toEqual([`yuna:${root}`]);
  });

  it("calls whoever waited when the work it waited for is dropped", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    room.end(yuna, root);
    room.calls();
    room.drop(yuna, work);
    expect(room.record(work).state).toBe("cancelled");
    expect(room.record(under).state).toBe("cancelled");
    expect(room.calls()).toEqual([`yuna:${root}`]);
  });

  it("ends work given to oneself without a call", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const own = room.given(yuna, yuna, root);
    room.done(yuna, own, null, null, root);
    expect(room.record(own).state).toBe("done");
    expect(room.calls()).toEqual([]);
    room.done(yuna, root);
    expect(room.record(root).state).toBe("done");
  });

  it("cannot be done while work under it is open", () => {
    const room = new Room();
    const root = room.owner(yuna);
    room.given(yuna, juno, root);
    expect(room.done(yuna, root)).toMatchObject({ code: "work_waits" });
  });
});

describe("questions and reviews (ADR-0700)", () => {
  it("asks anyone above directly, and the asker is not given the record back", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.given(juno, orin, work);
    room.end(yuna, root);
    room.end(juno, work);
    room.calls();
    room.ask(orin, review, yuna);
    room.end(orin, review);
    expect(room.calls()).toEqual([`yuna:${review}`]);
    room.send(yuna, review);
    expect(room.calls()).toEqual([`orin:${review}`]);
    expect(room.ask(orin, review, haru)).toMatchObject({ code: "work_not_above" });
  });

  it("sends a question asked again with nothing new one step up, until the owner", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.ask(juno, work, yuna);
    room.send(yuna, work);
    room.ask(juno, work, yuna);
    expect(room.record(work).with).toEqual(OWNER);
    expect(room.calls()).toEqual([]);
  });

  it("sends a result that names the same commit again one step up", () => {
    const room = new Room();
    const work = room.given(yuna, juno, room.owner(yuna));
    const commit = "a".repeat(40);
    room.done(juno, work, commit);
    room.send(yuna, work, commit);
    expect(room.record(work)).toMatchObject({ with: juno, result: null });
    room.done(juno, work, commit);
    room.send(yuna, work);
    expect(room.record(work).with).toEqual(OWNER);
  });

  // pli_1d64b399: Noel gave a new finding, and Yuna's second send-back went to the owner instead.
  it("sends each new result without a commit back to its worker, up to a bound (ADR-0905)", () => {
    const room = new Room();
    const work = room.given(yuna, juno, room.owner(yuna));
    for (let round = 0; round < 3; round += 1) {
      room.done(juno, work);
      room.send(yuna, work);
      expect(room.record(work)).toMatchObject({ with: juno, result: null });
    }
    room.done(juno, work);
    room.send(yuna, work);
    expect(room.record(work).with).toEqual(OWNER);
    // The one whose send-back went up cannot send it down again for the owner.
    expect(room.send(yuna, work)).toMatchObject({ ok: false, code: "work_with_owner" });
  });

  it("starts the bound again at a new commit, and counts each sender on its own (ADR-0905)", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const parent = room.given(yuna, haru, root);
    const work = room.given(haru, juno, parent);
    const back = (by: typeof haru, commit: string | null = null) => {
      room.done(juno, work);
      room.send(by, work, commit);
      return room.record(work).with;
    };
    for (let round = 0; round < 3; round += 1) expect(back(haru)).toEqual(juno);
    expect(back(haru, "b".repeat(40))).toEqual(juno);
    for (let round = 0; round < 2; round += 1) expect(back(haru)).toEqual(juno);
    expect(back(haru)).toEqual(yuna);
    room.send(yuna, work);
    expect(room.record(work)).toMatchObject({ with: juno, result: null });
    expect(back(haru)).toEqual(yuna);
  });

  it("finishes reviewed work only with the approved commit", () => {
    const [first, second] = ["a".repeat(40), "b".repeat(40)];
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(juno, orin, work, work);
    room.done(orin, review, first, "approve");
    room.end(juno, work, { changedFiles: true });
    room.done(juno, work, second);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    room.send(yuna, work);
    room.done(juno, work, first);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("done");
  });

  it("sends work back and forth between two workers at most once with nothing new", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.hand(juno, work, orin);
    expect(room.record(work).with).toEqual(orin);
    room.hand(orin, work, haru);
    expect(room.record(work).with).toEqual(yuna);
  });
});

describe("the owner's stop and usage limits (ADR-0700)", () => {
  const stopped = () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    return { room, root, work };
  };

  it("starts nothing for a stopped agent in that conversation until the owner writes there", () => {
    const { room, root, work } = stopped();
    room.end(juno, work, { ending: { kind: "stopped" } });
    expect(room.record(work)).toMatchObject({ with: OWNER, stopped: juno });
    expect(room.calls()).toEqual([]);
    room.given(yuna, juno, root, "later");
    expect(room.calls()).toEqual([]);
    const elsewhere = agent("juno", "wsp_other");
    const other = room.given(yuna, elsewhere, root, "elsewhere");
    expect(room.calls()).toEqual([`juno:${other}`]);
    const message = room.owner(juno);
    expect(room.calls()).toEqual([]);
    room.answeredByOwner(juno, work, message);
    expect(room.calls()).toEqual([`juno:${work}`]);
  });

  it("keeps the stop when a result under the stopped work arrives", () => {
    const { room, root, work } = stopped();
    const under = room.given(juno, orin, work);
    room.end(juno, work, { ending: { kind: "stopped" } });
    room.calls();
    room.done(orin, under);
    expect(room.calls()).toEqual([]);
    expect(room.record(root).state).toBe("open");
  });

  it("starts limited work once, at the reset the provider named, and moves nothing up", () => {
    const { room, work } = stopped();
    for (let turn = 0; turn < 3; turn += 1) {
      const until = `2026-12-02T1${turn + 1}:00:00.000Z`;
      room.end(juno, work, { ending: { kind: "limited", until } });
      expect(room.record(work)).toMatchObject({ with: juno });
      expect(room.calls("2026-12-02T10:59:59.000Z")).toEqual([]);
      expect(room.calls(until)).toEqual([`juno:${work}`]);
      expect(room.calls(until)).toEqual([]);
    }
  });

  it("does not start limited work when the provider named no time, until the owner writes", () => {
    const { room, work } = stopped();
    room.end(juno, work, { ending: { kind: "limited", until: null } });
    expect(room.calls("2027-01-01T00:00:00.000Z")).toEqual([]);
    room.owner(juno);
    expect(room.calls()).toContain(`juno:${work}`);
  });
});

describe("gone parties (ADR-0700)", () => {
  it("gives a removed agent's records to their requesters in the same move", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.given(juno, orin, work);
    room.end(yuna, root);
    room.end(juno, work);
    room.calls();
    room.gone(juno, yuna);
    expect(room.record(work).with).toEqual(yuna);
    expect(room.record(review)).toMatchObject({ with: orin, requester: yuna });
    expect(room.calls()).toEqual([`yuna:${work}`]);
  });

  it("gives them to the lead when the requester is gone too", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.gone(yuna, haru);
    room.gone(juno, haru);
    expect(room.record(work).with).toEqual(haru);
  });
});

describe("what each record's last change was (ADR-0726 decision 1)", () => {
  it("keeps the cause of the newest change beside who made it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    expect(room.ledger.causes.get(work)).toBe("assigned");
    room.ask(juno, work, yuna);
    expect(room.ledger.causes.get(work)).toBe("asked");
    expect(room.ledger.causedBy.get(work)).toEqual(juno);
  });
});
