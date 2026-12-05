import { describe, expect, it } from "vitest";

import { OWNER } from "../src/work-record.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

const bora = agent("bora");
const [X, Y] = ["a".repeat(40), "b".repeat(40)];

/** Five days as the team has them, each from the owner's message to the last close (ADR-0700). */
describe("the team's work, from start to end", () => {
  it("two reviewers, one of whom finds a problem", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.end(yuna, root);
    expect(room.calls()).toEqual([`haru:${work}`]);
    room.done(haru, work, X);
    room.end(haru, work, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const one = room.review(yuna, orin, root, work);
    const two = room.review(yuna, bora, root, work);
    room.end(yuna, root);
    expect(room.calls()).toEqual([`orin:${one}`, `bora:${two}`]);

    // Orin approves, which is not enough; Bora finds a problem, and Yuna is called at once.
    room.done(orin, one, X, "approve");
    room.end(orin, one);
    expect(room.calls()).toEqual([]);
    room.done(bora, two, X, "problem");
    room.end(bora, two);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.send(yuna, work);
    room.end(yuna, root);
    expect(room.calls()).toEqual([`haru:${work}`]);

    // The fix needs both again: Orin approved another commit.
    room.done(haru, work, Y);
    room.end(haru, work, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const three = room.review(yuna, bora, root, work);
    room.end(yuna, root);
    room.calls();
    room.done(bora, three, Y, "approve");
    room.end(bora, three);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    expect(room.done(yuna, root)).toMatchObject({
      code: "work_result_unapproved",
      involves: [work],
    });
    const four = room.review(yuna, orin, root, work);
    room.end(yuna, root);
    expect(room.calls()).toEqual([`orin:${four}`]);
    room.done(orin, four, Y, "approve");
    room.end(orin, four);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    expect(room.done(yuna, root).ok).toBe(true);
    room.end(yuna, root);
    expect(room.allEnded()).toBe(true);
    expect(room.calls()).toEqual([]);
  });

  it("work with a question to a teammate, and one to the owner", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    const under = room.given(juno, haru, work);
    room.end(juno, work);
    expect(room.calls()).toEqual([`haru:${under}`]);

    // Haru asks Yuna directly, over Juno's head, and goes on with the answer.
    room.ask(haru, under, yuna);
    room.end(haru, under);
    expect(room.calls()).toEqual([`yuna:${under}`]);
    room.send(yuna, under);
    room.end(yuna, under);
    expect(room.calls()).toEqual([`haru:${under}`]);

    // Haru asks the owner; the owner answers Haru, and Haru takes its work up again.
    room.ask(haru, under, OWNER);
    room.end(haru, under);
    expect(room.calls()).toEqual([]);
    const message = room.owner(haru);
    room.answeredByOwner(haru, under, message);
    room.done(haru, message);
    room.end(haru, message);
    expect(room.calls()).toEqual([`haru:${under}`]);
    room.done(haru, under, X);
    room.end(haru, under);
    expect(room.calls()).toEqual([`juno:${work}`]);
    room.done(juno, work, X);
    room.end(juno, work);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.done(yuna, root);
    room.end(yuna, root);
    expect(room.allEnded()).toBe(true);
  });

  it("a stop in the middle, and the owner's word to go on", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    const under = room.given(juno, haru, work);
    room.end(juno, work);
    room.calls();
    room.stop(juno);

    // The result of what it had given away comes back, and starts nothing.
    room.done(haru, under, X);
    room.end(haru, under);
    expect(room.calls()).toEqual([]);

    // The stopped agent's last commands start nothing either.
    expect(room.assign(juno, orin, work)).toMatchObject({ code: "work_you_are_stopped" });
    for (const move of [
      room.hand(juno, under, orin),
      room.send(juno, under),
      room.ask(juno, work, yuna),
      room.done(juno, work),
      room.drop(juno, under),
    ])
      expect(move).toMatchObject({ code: "work_you_are_stopped" });
    expect(room.calls()).toEqual([]);

    const message = room.owner(juno);
    expect(room.answeredByOwner(juno, work, message).ok).toBe(true);
    room.done(juno, message);
    room.end(juno, message);
    expect(room.calls()).toEqual([`juno:${work}`]);
    room.done(juno, work, X);
    room.end(juno, work);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.done(yuna, root);
    room.end(yuna, root);
    expect(room.allEnded()).toBe(true);
  });

  it("the worker is gone in the middle, then the reviewer", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.end(yuna, root);
    room.calls();
    room.gone(haru, yuna);
    expect(room.calls()).toEqual([`yuna:${work}`]);
    expect(room.hand(yuna, work, juno).ok).toBe(true);
    room.end(yuna, work);
    expect(room.calls()).toEqual([`juno:${work}`]);
    room.done(juno, work, X);
    room.end(juno, work, { changedFiles: true });
    expect(room.calls()).toEqual([`yuna:${root}`]);
    const review = room.review(yuna, orin, root, work);
    room.end(yuna, root);
    room.calls();
    room.gone(orin, yuna);
    expect(room.calls()).toEqual([`yuna:${review}`]);
    expect(room.hand(yuna, review, bora).ok).toBe(true);
    room.end(yuna, review);
    expect(room.calls()).toEqual([`bora:${review}`]);
    room.done(bora, review, X, "approve");
    room.end(bora, review);
    expect(room.calls()).toEqual([`yuna:${root}`]);
    room.done(yuna, root);
    room.end(yuna, root);
    expect(room.allEnded()).toBe(true);
  });

  it("a usage limit for the worker, and then for the requester", () => {
    const [first, second] = ["2026-12-02T13:00:00.000Z", "2026-12-02T18:00:00.000Z"];
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.end(yuna, root);
    room.calls();
    room.end(juno, work, { ending: { kind: "limited", until: first } });
    expect(room.calls()).toEqual([]);
    expect(room.calls(first)).toEqual([`juno:${work}`]);
    room.done(juno, work, X);
    room.end(juno, work, { changedFiles: true });
    expect(room.calls(first)).toEqual([`yuna:${root}`]);
    room.end(yuna, root, { ending: { kind: "limited", until: second } });
    expect(room.record(work)).toMatchObject({ state: "open", with: yuna });
    expect(room.calls(first)).toEqual([]);
    expect(room.calls(second)).toEqual([`yuna:${root}`]);
    room.done(yuna, root);
    room.end(yuna, root);
    expect(room.allEnded()).toBe(true);
    expect(room.calls(second)).toEqual([]);
  });
});

describe("a review ends with a verdict (ADR-0700)", () => {
  it("and no other way, so that silence never approves", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.done(haru, work, X);
    const review = room.review(yuna, orin, root, work);
    expect(room.done(orin, review, X)).toMatchObject({ code: "work_verdict_needed" });
    expect(room.done(orin, review, X, "approve").ok).toBe(true);
  });

  // pli_77e9d35f: Bora and Orin were refused (work_not_yours) giving verdicts from another session.
  it("from any session of the reviewing agent, and from no other agent", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    room.done(haru, work, X);
    const review = room.review(yuna, orin, root, work);
    const elsewhere = agent("orin", "wsp_other");
    // A review still says nothing by ending, from there as from its own session.
    expect(room.done(elsewhere, review, X)).toMatchObject({ code: "work_verdict_needed" });
    expect(room.done(agent("juno", "wsp_other"), review, X, "approve")).toMatchObject({
      code: "work_not_yours",
    });
    expect(room.done(elsewhere, review, X, "approve").ok).toBe(true);
    expect(room.record(review)).toMatchObject({
      result: { verdict: "approve" },
      verdicts: [{ by: elsewhere, verdict: "approve" }],
    });
  });
});

describe("an agent gives the result of its own work from any of its sessions (pli_77e9d35f)", () => {
  // Sena asked Orin for a re-review on pli_7855eeb5 as a plain record, without --reviews, and
  // Orin's verdict from another conversation was refused as not its move.
  it("with a verdict on a plain record, which need not ask for one", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const ask = room.given(yuna, orin, root);
    const elsewhere = agent("orin", "wsp_other");
    expect(room.done(agent("bora", "wsp_other"), ask, X, "approve")).toMatchObject({
      code: "work_not_yours",
    });
    expect(room.done(elsewhere, ask, X, "approve").ok).toBe(true);
    expect(room.record(ask)).toMatchObject({ result: { verdict: "approve" } });
  });

  it("with a result alone, but not on work another agent holds", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, orin, root);
    const elsewhere = agent("orin", "wsp_other");
    expect(room.done(agent("haru", "wsp_room"), work, X)).toMatchObject({
      code: "work_not_yours",
    });
    expect(room.done(elsewhere, work, X).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ result: { verdict: null } });
    // Haru's work is Haru's to finish, from whichever session Orin is in.
    const haruWork = room.given(yuna, haru, root);
    expect(room.done(elsewhere, haruWork, X)).toMatchObject({ code: "work_not_yours" });
  });
});

describe("a result that is being reviewed waits (ADR-0700)", () => {
  // Yuna has asked someone else meanwhile, so the result calls Yuna by itself.
  const reviewed = (asks: "owner" | "above") => {
    const room = new Room();
    const top = room.owner(juno);
    const root = asks === "owner" ? room.owner(yuna) : room.given(juno, yuna, top);
    const work = room.given(yuna, haru, root);
    room.ask(yuna, root, asks === "owner" ? OWNER : juno);
    room.end(yuna, root);
    room.calls();
    room.done(haru, work, X);
    room.end(haru, work);
    expect(room.calls()).toEqual([`yuna:${work}`]);
    const review = room.review(yuna, orin, root, work);
    room.end(yuna, work);
    expect(room.record(work).with).toEqual(yuna);
    expect(room.calls()).toEqual([`orin:${review}`]);
    return { room, root, work, review };
  };

  it("with its requester, who is called when the review has ended", () => {
    for (const asks of ["owner", "above"] as const) {
      const { room, work, review } = reviewed(asks);
      room.done(orin, review, X, "approve");
      room.end(orin, review);
      expect(room.calls()).toContain(`yuna:${work}`);
      room.end(yuna, work);
      expect(room.record(work).state).toBe("done");
    }
  });

  it("and does not call its requester while a review that was asked for before is open", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, haru, root);
    const review = room.review(yuna, orin, root, work);
    room.ask(yuna, root, OWNER);
    room.end(yuna, root);
    room.calls();
    room.done(haru, work, X);
    room.end(haru, work);
    expect(room.calls()).toEqual([]);
    room.done(orin, review, X, "approve");
    expect(room.calls()).toContain(`yuna:${work}`);
  });

  it("and calls at once for a problem, while another review is still open", () => {
    const { room, work, review } = reviewed("owner");
    const other = room.review(yuna, bora, room.record(work).parentId!, work);
    room.calls();
    room.done(orin, review, X, "problem");
    expect(room.calls()).toContain(`yuna:${work}`);
    room.end(yuna, work);
    expect(room.record(work)).toMatchObject({ state: "open", with: yuna });
    room.done(bora, other, X, "approve");
    expect(room.calls()).toContain(`yuna:${work}`);
  });
});

describe("one turn for what belongs together (ADR-0700)", () => {
  /** Yuna waits for the owner, so nothing is shown with the record it was given under. */
  const waiting = () => {
    const room = new Room();
    const root = room.owner(yuna);
    const works = [room.given(yuna, haru, root), room.given(yuna, juno, root)] as const;
    room.ask(yuna, root, OWNER);
    room.end(yuna, root);
    room.calls();
    return { room, root, works };
  };

  it("shows a result with both its reviews, and closes the three", () => {
    const { room, root, works } = waiting();
    const [work, other] = works;
    room.done(haru, work, X);
    expect(room.calls()).toEqual([`yuna:${work}`]);
    const reviews = [room.review(yuna, orin, root, work), room.review(yuna, bora, root, work)];
    room.end(yuna, work);
    room.calls();
    room.done(orin, reviews[0]!, X, "approve");
    expect(room.calls()).toEqual([]);
    room.done(bora, reviews[1]!, X, "approve");
    expect(room.calls()).toEqual([`yuna:${work}`]);
    expect(room.shown(work).map(({ itemId }) => itemId)).toEqual(reviews);
    room.end(yuna, work);
    for (const itemId of [work, ...reviews]) expect(room.record(itemId).state).toBe("done");
    expect(room.record(other).state).toBe("open");
    expect(room.calls()).toEqual([]);
  });

  it("calls once for a problem, with the review that found it", () => {
    const { room, root, works } = waiting();
    const [work] = works;
    room.done(haru, work, X);
    room.calls();
    const reviews = [room.review(yuna, orin, root, work), room.review(yuna, bora, root, work)];
    room.end(yuna, work);
    room.calls();
    room.done(orin, reviews[0]!, X, "problem");
    expect(room.calls()).toEqual([`yuna:${work}`]);
    expect(room.shown(work).map(({ itemId }) => itemId)).toEqual([reviews[0]]);
    room.end(yuna, work);
    expect(room.record(reviews[0]!).state).toBe("done");
    expect(room.calls()).toEqual([]);
  });

  it("shows two results that came together in one turn, and calls again for one sent back", () => {
    const { room, works } = waiting();
    const [one, two] = works;
    room.done(haru, one, X);
    room.done(juno, two, Y);
    const [first, ...more] = room.pending();
    expect(more).toHaveLength(1);
    room.deliver(first!);
    expect(room.shown(one).map(({ itemId }) => itemId)).toEqual([two]);
    room.send(yuna, two);
    room.end(yuna, one);
    expect(room.record(one).state).toBe("done");
    expect(room.calls()).toEqual([`juno:${two}`]);
  });

  it("gives a review another agent asked for to that agent", () => {
    const { room, root, works } = waiting();
    const [work] = works;
    room.done(haru, work, X);
    room.calls();
    room.end(yuna, work);
    expect(room.record(work).state).toBe("done");
    const { room: next, works: again } = waiting();
    const elsewhere = next.owner(bora);
    next.done(haru, again[0], X);
    const review = next.review(bora, orin, elsewhere, again[0]);
    next.done(orin, review, X, "approve");
    expect(next.shown(again[0])).toEqual([]);
    next.end(bora, elsewhere);
    expect(next.calls()).toContain(`bora:${elsewhere}`);
    expect(root).not.toBe("");
  });
});

describe("stopped work of an agent that is gone (ADR-0700)", () => {
  it("says that it can only be dropped and given anew", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, juno, root);
    room.stop(juno);
    expect(room.hand(yuna, work, haru)).toMatchObject({ code: "work_stopped" });
    room.gone(juno, yuna);
    expect(room.hand(yuna, work, haru)).toMatchObject({ code: "work_stopped_gone" });
    expect(room.drop(yuna, work).ok).toBe(true);
    expect(room.assign(yuna, haru, root, "anew").ok).toBe(true);
  });
});
