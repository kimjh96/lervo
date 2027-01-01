import { describe, expect, it } from "vitest";

import { OWNER } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const [FIRST, SECOND, MERGE] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];

/** What the review of piece 1 found (ADR-0700), each as it was reproduced. */
describe("reviews belong to the work they review", () => {
  it("lets a requester finish after two reviews of different commits", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const [one, two] = [room.given(yuna, juno, root), room.given(yuna, haru, root)];
    const reviews = [
      room.review(yuna, orin, root, one),
      room.review(yuna, agent("bora"), root, two),
    ];
    room.done(orin, reviews[0]!, FIRST, "approve");
    room.done(agent("bora"), reviews[1]!, SECOND, "approve");
    expect(room.done(juno, one, FIRST).ok).toBe(true);
    expect(room.done(haru, two, SECOND).ok).toBe(true);
    expect(room.done(yuna, root).ok).toBe(true);
  });

  it("stops a commit the review did not approve, and a problem without a commit", () => {
    for (const verdict of ["approve", "problem"] as const) {
      const room = new Room();
      const root = room.owner(yuna);
      const work = room.given(yuna, juno, root);
      const review = room.review(juno, orin, work, work);
      room.done(orin, review, verdict === "approve" ? FIRST : null, verdict);
      room.done(juno, work, SECOND);
      room.calls();
      room.end(yuna, root);
      expect(room.record(work).state).toBe("open");
      expect(room.done(yuna, root)).toMatchObject({ code: "work_result_unapproved" });
    }
  });

  it("does not stop the requester for a problem found in other work", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.done(juno, work, null, "problem");
    expect(room.done(yuna, root).ok).toBe(true);
  });
});

/**
 * pli_a5c467f2: nine results sat with Yuna through dozens of her normal turn ends. Each one's
 * reviewer approved before the result came, naming no commit, or approved the commit that the
 * result's merge commit landed. The approval rule matched only the result's commit itself, so the
 * requester's turn end skipped them every time and said nothing.
 */
describe("a requester's normal turn end closes the results it was shown", () => {
  const reviewed = (approved: string | null, given: string) => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(yuna, orin, root, work);
    room.done(orin, review, approved, "approve");
    room.done(juno, work, given);
    // The owner's turn shows no result, so the result is shown in a turn of its own.
    room.end(yuna, root, { shown: [] });
    expect(room.record(work).state).toBe("open");
    expect(room.calls()).toEqual([`yuna:${root}`]);
    return { room, root, work };
  };

  it("for an approval that named no commit", () => {
    const { room, root, work } = reviewed(null, SECOND);
    room.end(yuna, root);
    expect(room.record(work).state).toBe("done");
    expect(room.shown(root)).toEqual([]);
  });

  it("for an approval of the commit its merge commit landed, as Git says", () => {
    const unseen = reviewed(FIRST, MERGE);
    unseen.room.end(yuna, unseen.root);
    expect(unseen.room.record(unseen.work).state).toBe("open");
    const { room, root, work } = reviewed(FIRST, MERGE);
    room.end(yuna, root, { landed: { covering: new Map([[MERGE, [FIRST]]]), before: new Map() } });
    expect(room.record(work).state).toBe("done");
  });

  it("but an approval that named no commit only for the first result after it", () => {
    // Bora's case on 7984848dd: Orin never saw SECOND, the fix after a send-back.
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(yuna, orin, root, work);
    room.done(orin, review, null, "approve");
    room.calls();
    room.done(juno, work, FIRST);
    room.calls();
    room.send(yuna, work);
    room.calls();
    room.done(juno, work, SECOND);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.done(yuna, root)).toMatchObject({ code: "work_result_unapproved" });
  });

  it("but an approval that named no commit for a result only for that result", () => {
    // Bora's case on 59ac8477b: Orin approved result 1 and never saw SECOND.
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(yuna, orin, root, work);
    room.done(juno, work, null);
    room.calls();
    room.done(orin, review, null, "approve");
    room.calls();
    room.send(yuna, work);
    room.calls();
    room.done(juno, work, SECOND);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.done(yuna, root)).toMatchObject({ code: "work_result_unapproved" });
  });

  it("also when the later result has no commit either", () => {
    // Bora's case on 6d9ace49f: Orin approved result 1 and never saw result 2.
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(yuna, orin, root, work);
    room.done(juno, work, null);
    room.calls();
    room.done(orin, review, null, "approve");
    room.calls();
    room.send(yuna, work);
    room.calls();
    room.done(juno, work, null);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.done(yuna, root)).toMatchObject({ code: "work_result_unapproved" });
  });

  it("and closes owner or own work that a no-commit approval came before", () => {
    // Bora's cases on c519fd980: the result is judged before it is recorded.
    const owners = new Room();
    const root = owners.owner(yuna);
    owners.done(orin, owners.review(yuna, orin, root, root), null, "approve");
    expect(owners.done(yuna, root).ok).toBe(true);
    const own = new Room();
    const work = own.given(juno, juno, null);
    own.done(orin, own.review(juno, orin, work, work), null, "approve");
    expect(own.done(juno, work).ok).toBe(true);
    expect(own.record(work).state).toBe("done");
  });

  it("and an approval that named no commit for a result without one closes it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const review = room.review(yuna, orin, root, work);
    room.done(juno, work, null);
    room.done(orin, review, null, "approve");
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("done");
  });

  it("but not for an approval of a commit before a fix", () => {
    const { room, root, work } = reviewed(FIRST, SECOND);
    room.end(yuna, root, { landed: { covering: new Map([[MERGE, [FIRST]]]), before: new Map() } });
    expect(room.record(work).state).toBe("open");
  });

  it("and so does the requester's own result", () => {
    const { room, root, work } = reviewed(null, SECOND);
    expect(room.done(yuna, root).ok).toBe(true);
    expect(room.record(work).state).toBe("done");
  });

  it("but not one it sent back, nor one a turn that failed was shown", () => {
    const failed = reviewed(null, SECOND);
    failed.room.end(yuna, failed.root, { ending: { kind: "failed" } });
    expect(failed.room.record(failed.work).state).toBe("open");
    const sent = reviewed(null, SECOND);
    sent.room.send(yuna, sent.work);
    sent.room.end(yuna, sent.root);
    expect(sent.room.record(sent.work)).toMatchObject({ state: "open", with: juno });
  });

  it("but not while a review is open, or a reviewer's problem stands", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const [open, problem] = [
      room.review(yuna, orin, root, work),
      room.review(yuna, haru, root, work),
    ];
    room.done(haru, problem, FIRST, "problem");
    room.done(juno, work, SECOND);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    room.done(orin, open, SECOND, "approve");
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
  });
});

describe("no circle through a result that may come back", () => {
  it("counts work that has a result and is not closed yet", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const one = room.given(yuna, juno, root);
    const two = room.assign(yuna, haru, root, "two", [one]);
    const twoId = two.ok ? two.itemId : "";
    const three = room.assign(yuna, orin, root, "three", [twoId]);
    const threeId = three.ok ? three.itemId : "";
    room.drop(yuna, one);
    const again = room.given(yuna, juno, root, "again");
    const four = room.assign(yuna, agent("bora"), root, "four", [again]);
    const fourId = four.ok ? four.itemId : "";
    const five = room.assign(yuna, agent("mira"), root, "five", [fourId]);
    const fiveId = five.ok ? five.itemId : "";
    expect(threeId).not.toBe("");
    room.reported(fourId);
    // `four` has its result and may be sent back, so `five` still leads to `again`.
    expect(room.assign(juno, haru, again, "six", [fiveId])).toMatchObject({ code: "work_circle" });
  });
});

describe("the owner is always heard", () => {
  it("calls at once for a message that came during other work, although work is open", () => {
    const room = new Room();
    const root = room.owner(juno);
    room.given(juno, orin, root);
    room.end(juno, root);
    room.calls();
    const other = new Room();
    expect(other.calls()).toEqual([]);
    room.owner(juno, false);
    expect(room.calls()).toEqual([`juno:${root}`]);
    room.end(juno, root);
    expect(room.record(root)).toMatchObject({ with: juno, again: false });
    expect(room.calls()).toEqual([]);
  });

  it("starts one turn for one message, whatever waits for the owner", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const works = [1, 2, 3].map(() => room.given(yuna, juno, root));
    for (const work of works) room.ask(juno, work, OWNER);
    const message = room.owner(juno);
    expect(room.calls()).toEqual([]);
    for (const work of works) expect(room.record(work).with).toEqual(OWNER);
    expect(room.answeredByOwner(juno, works[0]!, message).ok).toBe(true);
    expect(room.calls()).toEqual([`juno:${works[0]!}`]);
    expect(room.record(works[1]!).with).toEqual(OWNER);
  });

  it("lets an agent take the owner's answer only in the turn the owner's message started", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.ask(juno, work, OWNER);
    const message = room.owner(juno);
    expect(room.answeredByOwner(haru, work, message)).toMatchObject({ code: "work_not_yours" });
    expect(room.answeredByOwner(juno, work, message).ok).toBe(true);
    // pli_293d7c2c: outside that turn the asker takes its own question back; others still may not.
    const later = room.given(yuna, juno, root);
    room.ask(juno, later, OWNER);
    expect(room.answeredByOwner(haru, later, later)).toMatchObject({ code: "work_not_yours" });
    expect(room.answeredByOwner(juno, later, later).ok).toBe(true);
    expect(room.record(later)).toMatchObject({ with: juno, question: false });
  });

  it("never restarts stopped work for a message about something else", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const [one, two] = [room.given(yuna, juno, root), room.given(yuna, juno, root)];
    room.end(yuna, root);
    room.calls();
    room.end(juno, one, { ending: { kind: "stopped" } });
    const later = room.given(yuna, juno, root, "later");
    const message = room.owner(juno);
    for (const work of [one, two, later])
      expect(room.record(work)).toMatchObject({ with: OWNER, stopped: juno });
    room.done(juno, message);
    expect(room.calls()).toEqual([]);
    // Neither does an agent above.
    expect(room.send(yuna, one)).toMatchObject({ code: "work_not_yours" });
    const again = room.owner(juno);
    expect(room.answeredByOwner(juno, two, again).ok).toBe(true);
    expect(room.calls()).toEqual([`juno:${two}`]);
  });

  it("keeps a stop that was pressed while no turn ran", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.stop(juno);
    expect(room.calls()).toEqual([]);
    expect(room.record(work)).toMatchObject({ with: OWNER, stopped: juno });
  });

  it("leaves other limited work until the reset the provider named", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    const until = "2026-12-02T13:00:00.000Z";
    room.end(juno, work, { ending: { kind: "limited", until } });
    room.owner(juno);
    expect(room.calls()).toEqual([]);
    expect(room.calls(until)).toEqual([`juno:${work}`]);
  });
});

describe("a result is never lost on its way up", () => {
  it("goes up with the record when its requester's turns are cut off", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    room.end(yuna, root);
    room.done(orin, under, FIRST);
    // The record it belongs to waits for the owner, so the result calls its requester itself.
    room.ask(juno, work, OWNER);
    for (let turn = 0; turn < 2; turn += 1) {
      expect(room.calls()).toEqual([`juno:${under}`]);
      room.end(juno, under, { ending: { kind: "cut_off" } });
    }
    expect(room.record(under)).toMatchObject({ with: yuna, result: { commit: FIRST } });
  });

  it("is not accepted by silence after its requester's send-back sent it up", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    for (let turn = 0; turn < 2; turn += 1) {
      room.done(orin, under, FIRST);
      room.send(juno, under);
    }
    expect(room.record(under).with).toEqual(yuna);
    room.calls();
    room.end(yuna, under);
    expect(room.record(under)).toMatchObject({ state: "open", with: OWNER });
  });
});

describe("nothing goes to an agent that is gone", () => {
  const gone = () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.ask(juno, work, yuna);
    room.gone(juno, yuna);
    return { room, root, work };
  };

  it("refuses an answer to it and work for it, until the owner writes to it", () => {
    const { room, root, work } = gone();
    expect(room.send(yuna, work)).toMatchObject({ code: "work_worker_gone" });
    expect(room.assign(yuna, juno, root)).toMatchObject({ code: "work_worker_gone" });
    expect(room.hand(yuna, work, orin).ok).toBe(true);
    room.owner(juno);
    expect(room.assign(yuna, juno, root, "new").ok).toBe(true);
  });

  it("never moves up to it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    room.gone(juno, haru);
    room.gone(yuna, haru);
    room.calls();
    room.end(orin, under);
    room.calls();
    room.end(orin, under);
    expect([haru, OWNER]).toContainEqual(room.record(under).with);
  });
});

describe("what goes up comes back to the worker, and ends", () => {
  it("gives the first answer from above to the worker, also after work was sent back", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    room.done(orin, under);
    room.send(juno, under);
    room.calls();
    room.end(orin, under);
    room.calls();
    room.end(orin, under);
    room.calls();
    room.end(juno, under);
    expect(room.record(under).with).toEqual(yuna);
    room.send(yuna, under);
    expect(room.record(under).with).toEqual(orin);
  });

  it("stays a question while it goes up", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const under = room.given(juno, orin, work);
    room.ask(orin, under, juno);
    room.calls();
    room.end(juno, under);
    expect(room.record(under)).toMatchObject({ with: yuna, question: true });
  });

  it("refuses to hand work to the agent that has it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    expect(room.hand(yuna, work, juno)).toMatchObject({ code: "work_same_worker" });
    expect(room.hand(juno, work, juno)).toMatchObject({ code: "work_same_worker" });
  });

  it("takes a result from below as new, so a later question reaches who was asked", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.ask(juno, work, yuna);
    room.send(yuna, work);
    const under = room.given(juno, orin, work);
    room.done(orin, under);
    room.ask(juno, work, yuna);
    expect(room.record(work).with).toEqual(yuna);
  });

  it("gives work outside a turn for a record as a record of its own", () => {
    const room = new Room();
    room.owner(yuna);
    const given = room.assign(juno, yuna, null);
    expect(given.ok && room.record(given.itemId)).toMatchObject({ parentId: null, worker: yuna });
  });
});
