import { describe, expect, it } from "vitest";

import { LERVO, type WorkParty } from "../src/work-record.js";
import { unapprovedWords } from "../src/work-record-approval.js";
import { landedRanges, resultsLanded } from "../src/work-record-landed.js";
import {
  landedRangeKey,
  landedReviewerAskId,
  landedReviewId,
} from "../src/work-record-landed-review.js";
import { agent, at, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_78809554: on 2026-12-08 #1465 landed its head 2427e04ac (merge b952d3ae4) while Bora's
 * approval named 655957752. A look skipped the landed result its reviews did not approve and called
 * nobody; only its worker noticed and asked for the reviews again. Each reviewer whose word holds
 * such a result is now given a review of what landed.
 */
const approved = "6".repeat(40);
const head = "2".repeat(40);
const merge = "b".repeat(40);
const landed = { covering: new Map([[merge, [head]]]), before: new Map() };
const bora = agent("bora");
/** What Git says of whether the landed head has the approved commit in its history. */
const follows = (answer: boolean) => new Map([[landedRangeKey({ approved, head }), answer]]);

/** Juno's work, judged by Orin at `approved`, whose result names the merge that landed `head`. */
function landedPastApproval(verdict: "approve" | "problem" = "approve") {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  const review = room.review(juno, orin, work, work);
  expect(room.done(orin, review, approved, verdict).ok).toBe(true);
  expect(room.done(juno, work, merge).ok).toBe(true);
  expect(room.record(work)).toMatchObject({ state: "open", with: yuna });
  room.calls();
  return { room, root, work, review };
}

const look = (room: Room, onMain = new Set([merge])) =>
  resultsLanded(room.ledger, onMain, { landed, follows: follows(true), now: at });

/**
 * Lervo starts the record from what Git said, so every change of the look is by Lervo and the
 * record is caused by Lervo, never by the owner (pli_28645ebe).
 */
function startedByLervo(move: ReturnType<typeof look>, room: Room, itemId: string) {
  const authors = move.events.flatMap(({ type, payload }) =>
    type === "plan.work.changed" ? [(payload as { by: WorkParty }).by] : [],
  );
  expect(authors.length).toBeGreaterThan(0);
  expect(new Set(authors.map(({ kind }) => kind))).toEqual(new Set(["lervo"]));
  expect(room.ledger.causedBy.get(itemId)).toEqual(LERVO);
}

describe("a result that landed past its approval (pli_78809554)", () => {
  it("gives the reviewer a review of what landed after its approval, once", () => {
    const { room, work } = landedPastApproval();
    expect(look(room, new Set()).events).toEqual([]);
    const move = look(room);
    const started = room.apply(move);
    const itemId = landedReviewId(work, merge, orin.agentId);
    expect(started).toMatchObject({ ok: true, itemId });
    startedByLervo(move, room, itemId);
    // Juno asks for it, in Lervo's words (ADR-0877).
    expect(room.ledger.writtenBy.get(itemId)).toEqual(LERVO);
    expect(room.ledger.writtenBy.get(work)?.kind).not.toBe("lervo");
    expect(room.record(itemId)).toMatchObject({
      reviews: work,
      parentId: work,
      requester: juno,
      worker: orin,
      state: "open",
      title: `Review 666666666..222222222, which landed for ${work} past your approval`,
      doneWhen: `A verdict on ${head}: it landed with ${merge}, and your approval named ${approved}`,
    });
    expect(room.calls()).toEqual([`orin:${itemId}`]);
    // Its review is open: a later look starts nothing more, and the result stays open.
    expect(look(room).events).toEqual([]);
    expect(room.record(work)).toMatchObject({ state: "open" });
  });

  it("lets the reviewer's approval of the landed head end the wait", () => {
    const { room, root, work } = landedPastApproval();
    room.apply(look(room));
    const itemId = landedReviewId(work, merge, orin.agentId);
    expect(room.done(orin, itemId, head, "approve").ok).toBe(true);
    expect(unapprovedWords(room.ledger, room.record(work), merge, landed)).toEqual([]);
    // The verdict goes to Juno, who the review is for, and Yuna's turn shows her the result.
    expect(room.calls()).toEqual([`juno:${itemId}`, `yuna:${root}`]);
    expect(look(room).events).toEqual([]);
  });

  it("asks a reviewer whose problem held of the landed head itself", () => {
    const { room, work } = landedPastApproval("problem");
    room.apply(look(room));
    const itemId = landedReviewId(work, merge, orin.agentId);
    expect(room.record(itemId)).toMatchObject({
      worker: orin,
      title: `Review 222222222, which landed for ${work} before you approved it`,
      doneWhen: `A verdict on ${head}: it landed with ${merge} while your word did not approve it`,
    });
  });

  it("names no range when the approved commit is not in the landed head's history", () => {
    const { room, work } = landedPastApproval();
    // Git is asked only for the review the look is about to start.
    expect(landedRanges(room.ledger, new Set(), landed)).toEqual([]);
    expect(landedRanges(room.ledger, new Set([merge]), landed)).toEqual([{ approved, head }]);
    const said = { landed, follows: follows(false), now: at };
    room.apply(resultsLanded(room.ledger, new Set([merge]), said));
    expect(room.record(landedReviewId(work, merge, orin.agentId))).toMatchObject({
      title: `Review 222222222, which landed for ${work} without the commit you approved`,
      doneWhen: `A verdict on ${head}: it landed with ${merge}, and your approval named ${approved}, which is not in its history`,
    });
    expect(landedRanges(room.ledger, new Set([merge]), landed)).toEqual([]);
  });

  it("says Git gave no answer rather than guess that one follows the other", () => {
    const { room, work } = landedPastApproval();
    room.apply(resultsLanded(room.ledger, new Set([merge]), { landed, now: at }));
    expect(room.record(landedReviewId(work, merge, orin.agentId))).toMatchObject({
      title: `Review 222222222, which landed for ${work} and is not the commit you approved`,
      doneWhen: `A verdict on ${head}: it landed with ${merge}, and your approval named ${approved}; Git did not say whether that is in its history`,
    });
  });

  it("names the commit itself when no merge reading says what it landed", () => {
    const { room, work } = landedPastApproval();
    const said = new Map([[landedRangeKey({ approved, head: merge }), true]]);
    room.apply(resultsLanded(room.ledger, new Set([merge]), { follows: said, now: at }));
    const itemId = landedReviewId(work, merge, orin.agentId);
    expect(room.record(itemId).doneWhen).toBe(
      `A verdict on ${merge}: it landed, and your approval named ${approved}`,
    );
  });

  it("gives every reviewer whose word holds a review of its own", () => {
    const { room, work } = landedPastApproval();
    const second = room.review(juno, bora, work, work);
    expect(room.done(bora, second, null, "problem").ok).toBe(true);
    room.apply(look(room));
    const reviews = [orin, bora].map(({ agentId }) => landedReviewId(work, merge, agentId));
    expect(reviews.map((itemId) => room.record(itemId).worker)).toEqual([orin, bora]);
  });

  it("starts nothing while a review of the result is still open", () => {
    const { room, work } = landedPastApproval();
    room.review(juno, bora, work, work);
    expect(look(room).events).toEqual([]);
  });

  it("starts the review of what landed once, whatever its verdict", () => {
    const { room, work } = landedPastApproval();
    room.apply(look(room));
    const itemId = landedReviewId(work, merge, orin.agentId);
    expect(room.done(orin, itemId, head, "problem").ok).toBe(true);
    expect(unapprovedWords(room.ledger, room.record(work), merge, landed)).toMatchObject([
      { itemId, holds: "problem" },
    ]);
    expect(look(room).events).toEqual([]);
  });

  /** Bora on 7f8a89a29: a look that holds a landed result must call somebody, whatever word holds. */
  function asksWorkerOnce(room: Room, work: string, worker: typeof juno, name: string) {
    room.calls();
    const itemId = landedReviewerAskId(work, merge);
    const move = look(room);
    expect(room.apply(move)).toMatchObject({ ok: true, itemId });
    startedByLervo(move, room, itemId);
    expect(room.record(itemId)).toMatchObject({
      parentId: work,
      requester: worker,
      worker,
      reviews: null,
      state: "open",
      title: `Find another reviewer for 222222222, which landed for ${work} unapproved`,
      doneWhen: `Another reviewer's verdict on ${head}: no word that holds it can be asked again`,
    });
    expect(room.calls()).toEqual([`${name}:${itemId}`]);
    // A second look calls nobody, and the result stays open.
    expect(look(room).events).toEqual([]);
    expect(room.calls()).toEqual([]);
    expect(room.record(work)).toMatchObject({ state: "open" });
  }

  it("asks the worker once to find another reviewer when only its own word holds", () => {
    const room = new Room();
    const work = room.given(yuna, juno, room.owner(yuna));
    const review = room.review(juno, orin, work, work);
    expect(room.done(orin, review, approved, "approve").ok).toBe(true);
    room.hand(juno, work, orin);
    expect(room.done(orin, work, merge).ok).toBe(true);
    expect(unapprovedWords(room.ledger, room.record(work), merge, landed)).toMatchObject([
      { by: orin, holds: "own" },
    ]);
    asksWorkerOnce(room, work, orin, "orin");
  });

  it("asks the worker once to find another reviewer when only a gone reviewer's word holds", () => {
    const { room, work } = landedPastApproval();
    room.gone(orin, yuna);
    expect(unapprovedWords(room.ledger, room.record(work), merge, landed)).toMatchObject([
      { holds: "gone" },
    ]);
    asksWorkerOnce(room, work, juno, "juno");
  });

  it("gives a reviewer whose word holds a review instead of asking the worker", () => {
    const { room, work } = landedPastApproval();
    const second = room.review(juno, bora, work, work);
    expect(room.done(bora, second, approved, "approve").ok).toBe(true);
    room.gone(orin, yuna);
    room.apply(look(room));
    expect(room.ledger.records.has(landedReviewerAskId(work, merge))).toBe(false);
    expect(room.record(landedReviewId(work, merge, bora.agentId)).worker).toEqual(bora);
  });
});
