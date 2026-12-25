import { describe, expect, it } from "vitest";

import { OWNER } from "../src/work-record.js";
import { unapprovedWords } from "../src/work-record-approval.js";
import { waitingFor } from "../src/work-record-links.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const [X, Y, Z] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];

describe("the way the team reviews, from start to end (ADR-0700)", () => {
  it("goes from a result through a problem and a fix to an approved close", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.end(yuna, root);
    expect(room.calls()).toEqual([`haru:${work}`]);

    // Haru gives commit X, and Yuna asks Orin to review it.
    expect(room.done(haru, work, X).ok).toBe(true);
    room.end(haru, work, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const review = room.review(yuna, orin, root, work);
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.calls()).toEqual([`orin:${review}`]);

    // Orin finds a problem, and Yuna sends the work back.
    expect(room.done(orin, review, X, "problem").ok).toBe(true);
    room.end(orin, review);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    expect(room.send(yuna, work).ok).toBe(true);
    room.end(yuna, root);
    expect(room.record(review).state).toBe("done");
    expect(room.calls()).toEqual([`haru:${work}`]);

    // Haru gives the fix Y. It is not closed before it is approved.
    expect(room.done(haru, work, Y).ok).toBe(true);
    room.end(haru, work, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const again = room.review(yuna, orin, root, work);
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.calls()).toEqual([`orin:${again}`]);

    // Orin approves Y, and everything closes.
    expect(room.done(orin, again, Y, "approve").ok).toBe(true);
    room.end(orin, again);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    expect(room.done(yuna, root).ok).toBe(true);
    room.end(yuna, root);
    for (const itemId of [root, work, review, again])
      expect(room.record(itemId).state).toBe("done");
    expect(room.calls()).toEqual([]);
  });

  it("lets an agent that finished its own work in a turn give out more, which comes back to it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    expect(room.done(yuna, root).ok).toBe(true);
    // The same turn hands out what comes next: it is Yuna's own work, and its result calls her.
    const next = room.given(yuna, haru, root);
    expect(room.record(next)).toMatchObject({
      parentId: root,
      requester: yuna,
      worker: haru,
      state: "open",
    });
    room.end(yuna, root);
    expect(room.calls()).toEqual([`haru:${next}`]);
    expect(room.done(haru, next, X).ok).toBe(true);
    room.end(haru, next, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${next}`]);
  });

  it("shows a result that came while its requester's turn ran, once that turn ends", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const first = room.given(yuna, haru, root);
    const second = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    // Haru's result lands while Yuna works on the owner's next words, which show no result.
    room.owner(yuna);
    expect(room.done(haru, first, X).ok).toBe(true);
    room.end(haru, first, { changedFiles: true });
    room.end(yuna, root, { shown: [] });
    // Juno's work is still open, yet the result is shown now, and not taken as accepted unseen.
    expect(room.record(first).state).toBe("open");
    expect(room.calls()).toEqual([`yuna:${root}`]);
    // A turn that shows it accepts it, and nothing calls again.
    room.end(yuna, root);
    expect(room.record(first).state).toBe("done");
    expect(room.record(second).state).toBe("open");
    expect(room.calls()).toEqual([]);
  });

  it("gives nobody above an agent work after it finished its own, so work still only goes down", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(room.done(haru, work, X).ok).toBe(true);
    expect(room.assign(haru, yuna, work)).toMatchObject({ code: "work_upward", itemId: work });
    // What it gives out instead keeps everyone above it, however far down the work goes.
    const next = room.given(haru, juno, work);
    expect(room.assign(juno, yuna, next)).toMatchObject({ code: "work_upward", itemId: next });
    expect(room.assign(juno, haru, next)).toMatchObject({ code: "work_upward", itemId: next });
    expect(room.done(juno, next, Y).ok).toBe(true);
    expect(room.assign(juno, yuna, next)).toMatchObject({ code: "work_upward", itemId: next });
  });

  it("lets the requester take a result with done, as the end of its turn would", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(room.done(haru, work, X).ok).toBe(true);
    // Only the requester holding it takes it; nobody else's done reaches it.
    expect(room.done(juno, work, null, null, root)).toMatchObject({ code: "work_not_yours" });
    expect(room.done(yuna, work, null, null, root).ok).toBe(true);
    expect(room.record(work).state).toBe("done");
  });

  it("never reads a requester's done with a verdict or commit as taking the result", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(room.done(haru, work, X).ok).toBe(true);
    // Meant as a rejection: refused, so the result is not taken by mistake.
    expect(room.done(yuna, work, null, "problem", root)).toMatchObject({
      code: "work_take_has_no_verdict",
    });
    expect(room.done(yuna, work, null, "approve", root)).toMatchObject({
      code: "work_take_has_no_verdict",
    });
    expect(room.done(yuna, work, Y, null, root)).toMatchObject({
      code: "work_take_has_no_verdict",
    });
    expect(room.record(work).state).toBe("open");
  });

  it("takes no result with done while a review of it has not approved its commit", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const review = room.review(yuna, orin, root, work);
    room.done(orin, review, X, "problem");
    room.done(haru, work, Y);
    expect(room.done(yuna, work, null, null, root)).toMatchObject({
      code: "work_not_approved",
      involves: [review],
    });
    expect(room.record(work).state).toBe("open");
  });

  it("still gives out nothing under work its requester dropped", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(room.drop(yuna, work).ok).toBe(true);
    expect(room.assign(haru, juno, work)).toMatchObject({ code: "work_ended", itemId: work });
  });

  it("does the same when the worker asks for its own review", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const review = room.review(haru, orin, work, work);
    room.done(orin, review, X, "problem");
    room.send(haru, review, Y);
    room.done(orin, review, Y, "approve");
    expect(room.done(haru, work, Y).ok).toBe(true);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("done");
  });

  it("never closes work before its result is approved, by silence or by its requester's end", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const review = room.review(yuna, orin, root, work);
    room.done(orin, review, X, "problem");
    room.done(haru, work, Y);
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
    expect(room.done(yuna, root)).toMatchObject({
      code: "work_result_unapproved",
      involves: [work],
    });
  });

  it("does not close work while a review of it is open, whoever asked for that review", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const other = room.given(yuna, juno, root);
    room.review(juno, orin, other, work);
    room.done(haru, work, X);
    room.calls();
    room.end(yuna, root);
    expect(room.record(work).state).toBe("open");
  });
});

describe("a review asked for elsewhere (ADR-0700)", () => {
  it("is waited for, and its approval calls the requester of the work", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.end(yuna, root);
    room.calls();
    room.done(haru, work, X);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const elsewhere = room.owner(juno);
    const review = room.review(juno, orin, elsewhere, work);
    room.end(yuna, root);
    expect(room.record(root)).toMatchObject({ with: yuna, again: false });
    expect(room.calls()).toEqual([`orin:${review}`]);
    room.done(orin, review, X, "approve");
    expect(room.calls()).toContain(`yuna:${root}`);
    room.end(yuna, root);
    expect(room.record(work).state).toBe("done");
  });
});

describe("work put aside or dropped holds up nothing (ADR-0700)", () => {
  // A record put aside never opens again, so work that still waited for it would wait forever.
  it.each([true, false])("lets the work above and the work after it go on (aside %s)", (aside) => {
    const room = new Room();
    const root = room.owner(yuna);
    const step = room.given(yuna, haru, root);
    const next = room.assign(orin, juno, room.owner(orin), "next", [step]).itemId!;
    room.calls();
    const waits = (itemId: string) =>
      waitingFor(room.ledger, room.record(itemId)).map((item) => item.itemId);
    expect([waits(root), waits(next)]).toEqual([[step], [step]]);
    room.drop(yuna, step, aside);
    expect(room.record(step).state).toBe(aside ? "aside" : "cancelled");
    expect([waits(root), waits(next)]).toEqual([[], []]);
    expect(room.calls()).toContain(`juno:${next}`);
    expect(room.done(juno, next, X).ok).toBe(true);
  });
});

describe("a problem stays until its reviewer approves (ADR-0700)", () => {
  const found = () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const review = room.review(haru, orin, work, work);
    room.done(orin, review, X, "problem");
    const closes = (commit: string) => {
      expect(room.done(haru, work, commit).ok).toBe(true);
      room.calls();
      room.end(yuna, root);
      return room.record(work).state;
    };
    return { room, root, work, review, closes };
  };

  it("also when the worker drops the review, puts it aside, or sends it back and drops it", () => {
    for (const way of ["drop", "aside", "send"] as const) {
      const { room, review, closes } = found();
      if (way === "send") room.send(haru, review, Y);
      room.drop(haru, review, way === "aside");
      expect(closes(X)).toBe("open");
    }
  });

  it("also when the worker hands the review to another agent, or asks another one", () => {
    const handed = found();
    handed.room.send(haru, handed.review, Y);
    handed.room.hand(haru, handed.review, juno);
    handed.room.done(juno, handed.review, Y, "approve");
    expect(handed.closes(Y)).toBe("open");
    const other = found();
    const second = other.room.review(haru, juno, other.work, other.work);
    other.room.done(juno, second, Y, "approve");
    expect(other.closes(Y)).toBe("open");
  });

  // pli_b62c4560: #1386's take was refused naming only review pli_f44bb05a, whose holder (Bora)
  // had approved, never Orin's problem that the review carried when Orin handed it on.
  it("names the reviewer whose problem holds a handed review, when the take is refused", () => {
    const { room, root, work, review } = found();
    room.send(haru, review, Y);
    room.hand(orin, review, juno);
    room.done(juno, review, Y, "approve");
    expect(room.done(haru, work, Y).ok).toBe(true);
    expect(room.done(yuna, work, null, null, root)).toEqual({
      ok: false,
      code: "work_not_approved",
      itemId: work,
      involves: [review],
      holding: [{ itemId: review, by: orin, holds: "problem", commit: X, with: juno }],
    });
  });

  // Bora on db75358d5: while the agent the review was handed to has not judged it, the problem
  // before the handover is named beside the open review, so the requester never asks only that one.
  it("names the problem a handed review carries while it is still open", () => {
    const { room, root, work } = found();
    expect(room.done(haru, work, Y).ok).toBe(true);
    // A review asked after the result: Orin finds a problem, Yuna sends it back, Orin hands it on.
    const again = room.review(yuna, orin, root, work);
    expect(room.done(orin, again, Y, "problem").ok).toBe(true);
    expect(room.send(yuna, again, Y).ok).toBe(true);
    expect(room.hand(orin, again, juno).ok).toBe(true);
    expect(room.done(yuna, work, null, null, root)).toEqual({
      ok: false,
      code: "work_not_approved",
      itemId: work,
      involves: [again],
      holding: [
        { itemId: again, by: juno, holds: "open", commit: null, with: null },
        { itemId: again, by: orin, holds: "problem", commit: Y, with: juno },
      ],
    });
  });

  it("refuses naming only the open review, while its words name the problem of another", () => {
    const { room, root, work, review } = found();
    expect(room.done(haru, work, Y).ok).toBe(true);
    const second = room.review(yuna, juno, root, work);
    expect(room.done(yuna, work, null, null, root)).toMatchObject({
      code: "work_not_approved",
      involves: [second],
      holding: [
        { itemId: second, by: juno, holds: "open" },
        { itemId: review, by: orin, holds: "problem", commit: X, with: null },
      ],
    });
  });

  it("until a reviewer that is gone is followed by another's approval of that commit", () => {
    const { room, work, closes } = found();
    room.gone(orin, yuna);
    const second = room.review(haru, juno, work, work);
    room.done(juno, second, Z, "approve");
    expect(closes(Y)).toBe("open");
    // pli_b62c4560: the gone reviewer's word waits for another's approval of this very commit.
    expect(unapprovedWords(room.ledger, room.record(work), Y)).toMatchObject([
      { by: orin, holds: "gone", commit: X },
      { by: juno, holds: "other", commit: Z },
    ]);
    const next = found();
    next.room.gone(orin, yuna);
    const good = next.room.review(haru, juno, next.work, next.work);
    next.room.done(juno, good, Y, "approve");
    expect(next.closes(Y)).toBe("done");
  });

  it("names a word on the agent's own work, which only another reviewer's approval answers", () => {
    const { room, work, review } = found();
    room.hand(haru, work, orin);
    expect(room.record(work).worker).toEqual(orin);
    expect(unapprovedWords(room.ledger, room.record(work), X)).toEqual([
      { itemId: review, by: orin, holds: "own", commit: X, with: null },
    ]);
  });

  it("and only an open record is reviewed, never by the agent that did it", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    expect(room.reviewMove(yuna, orin, root, "pli_ffffffffffffffffffffffff")).toMatchObject({
      code: "work_unknown",
    });
    expect(room.reviewMove(yuna, haru, root, work)).toMatchObject({ code: "work_own_review" });
    const review = room.review(yuna, orin, root, work);
    expect(room.hand(yuna, review, haru)).toMatchObject({ code: "work_own_review" });
    room.drop(yuna, work);
    expect(room.reviewMove(yuna, orin, root, work)).toMatchObject({ code: "work_ended" });
  });
});

describe("a stop is the owner's alone to end (ADR-0700)", () => {
  it("is not got round by handing the stopped work to another agent", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.stop(juno);
    expect(room.hand(yuna, work, haru)).toMatchObject({ code: "work_stopped" });
    expect(room.calls()).toEqual([]);
    expect(room.drop(yuna, work).ok).toBe(true);
  });

  it("gives back a teammate's question, and work that had come up, to the agent that was stopped", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const asked = room.given(juno, haru, work, "asked");
    const stuck = room.given(juno, orin, work, "stuck");
    room.end(yuna, root);
    room.end(juno, work);
    room.calls();
    room.ask(haru, asked, juno);
    room.end(orin, stuck);
    room.calls();
    room.end(orin, stuck);
    expect(room.record(stuck).with).toEqual(juno);
    room.stop(juno);
    const message = room.owner(juno);
    for (const itemId of [asked, stuck]) {
      expect(room.answeredByOwner(juno, itemId, message).ok).toBe(true);
      expect(room.record(itemId)).toMatchObject({ with: juno, stopped: null });
    }
    expect(room.record(asked).question).toBe(true);
    expect(room.calls()).toEqual([`juno:${asked}`, `juno:${stuck}`]);
    expect(room.send(juno, asked).ok).toBe(true);
    expect(room.record(asked).with).toEqual(haru);
  });

  it("lets the owner's word to the worker itself take its own work up", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    const asked = room.given(juno, haru, work);
    room.ask(haru, asked, juno);
    room.stop(juno);
    const message = room.owner(haru);
    expect(room.answeredByOwner(haru, asked, message).ok).toBe(true);
    expect(room.record(asked).with).toEqual(haru);
  });

  it("is not replaced by a usage limit", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.stop(juno);
    const until = "2026-12-02T13:00:00.000Z";
    room.end(juno, work, { ending: { kind: "limited", until } });
    room.given(yuna, juno, root, "later");
    expect(room.calls(until)).toEqual([]);
    expect(room.record(work)).toMatchObject({ with: OWNER });
    expect(agent("juno")).toEqual(juno);
  });
});
