import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import type { WorkMove } from "../src/work-record-draft.js";
import { dropWork } from "../src/work-record-drop.js";
import { workChangedElsewhere } from "../src/work-record-elsewhere.js";
import { finishWork } from "../src/work-record-moves.js";
import {
  answeredBy,
  answersQuestion,
  askOwner,
  questionClosed,
  withdrawQuestion,
} from "../src/work-record-questions.js";
import { agent, at, Room } from "./work-record-fixture.js";

/**
 * pli_d1c21572: on 2026-12-08 Yuna answered Sena's question pli_bc978ee6 at 05:03:57, which closed
 * it and made Sena's record ready. Sena's conversation was in another turn until 05:13:06, and the
 * answer's words reached Sena only with the call after it; in between, that turn saw the record only
 * as its move and asked the owner again (pli_cc0a757e at 05:12:36). The ledger now says who ended
 * the question, so each place the asker reads the record can say the answer with it.
 */
const yuna = agent("yuna", "wsp_main");
const sena = agent("sena", "wsp_release");

/** Stamps every change of a move with one time, as the store does for one write. */
function written(move: WorkMove, occurredAt: string): WorkMove {
  if (!move.ok) return move;
  return {
    ...move,
    events: move.events.map((event) =>
      event.type === "plan.work.changed"
        ? { ...event, payload: { ...event.payload, occurredAt } }
        : event,
    ),
  };
}

/** Sena asks the owner on Yuna's work, ends that turn, and starts another one in its conversation. */
function asking() {
  const room = new Room();
  const root = room.owner(yuna);
  room.calls();
  const work = room.given(yuna, sena, root, "Publish the patch");
  expect(room.calls()).toEqual([`sena:${work}`]);
  const questionId = room.newId();
  const asked = room.apply(
    askOwner(room.ledger, {
      itemId: work,
      questionId,
      by: sena,
      title: "Publish now or after #1494?",
      doneWhen: null,
      now: at,
    }),
  );
  expect(asked.ok).toBe(true);
  room.end(sena, work);
  // The owner writes to Sena: that turn runs while Yuna answers.
  const turn = room.owner(sena);
  expect(room.calls()).toEqual([]);
  return { room, work, question: questionId, turn };
}

describe("a question another agent ended (pli_d1c21572)", () => {
  it("names the answer on the record and its question, also after the call is made", () => {
    const { room, work, question } = asking();
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
    room.apply(written(returnWork(room.ledger, { itemId: question, by: yuna }), "t1"));
    expect(room.record(question)).toMatchObject({ state: "done" });
    const closed = { itemId: work, questionId: question, how: "answered", by: yuna };
    expect(questionClosed(room.ledger, room.record(work))).toEqual(closed);
    expect(answeredBy(room.ledger, room.record(question))).toEqual(yuna);
    // The call carries the answer too; the record still says it until it changes again.
    expect(room.calls()).toEqual([`sena:${work}`]);
    expect(questionClosed(room.ledger, room.record(work))).toEqual(closed);
  });

  it("is said to the asker's running turn as an answered record of its own", () => {
    const { room, question, turn } = asking();
    room.apply(written(returnWork(room.ledger, { itemId: question, by: yuna }), "t1"));
    const changed = workChangedElsewhere(room.ledger, {
      agent: sena,
      turnItemId: turn,
      from: { after: 0 },
    });
    expect(changed.map(({ record, change, by }) => [record.itemId, change, by])).toEqual([
      [question, "answered", yuna],
    ]);
  });

  it("names a question the owner's delegate drops, without an answer", () => {
    const { room, work, question } = asking();
    const juno = agent("juno", "wsp_main");
    const drop = dropWork(room.ledger, {
      itemId: question,
      by: juno,
      aside: false,
      ownerDelegate: true,
    });
    room.apply(written(drop, "t1"));
    expect(room.record(question)).toMatchObject({ state: "cancelled" });
    expect(questionClosed(room.ledger, room.record(work))).toEqual({
      itemId: work,
      questionId: question,
      how: "dropped",
      by: juno,
    });
    expect(answeredBy(room.ledger, room.record(question))).toBeNull();
  });

  it("names nothing on work that waits after the question rather than under it", () => {
    const { room, question } = asking();
    const bora = agent("bora", "wsp_release");
    const after = room.assign(sena, bora, null, "Publish after the answer", [question]);
    if (!after.ok) throw new Error(after.code);
    room.apply(written(returnWork(room.ledger, { itemId: question, by: yuna }), "t1"));
    expect(room.pending().map(({ itemId }) => itemId)).toContain(after.itemId);
    expect(questionClosed(room.ledger, room.record(after.itemId))).toBeNull();
  });

  it("names nothing when the asker takes its own question back", () => {
    const { room, work, question } = asking();
    room.apply(written(withdrawQuestion(room.ledger, room.record(question), { by: sena }), "t1"));
    expect(room.record(question)).toMatchObject({ state: "done" });
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
    expect(answeredBy(room.ledger, room.record(question))).toBeNull();
  });

  // pli_28b7e9eb: replays pli_3334b856. Haru gave work to its own other conversation, which asked
  // back on the record; the answer from the first conversation was read as Haru's own change.
  it("names the answer another conversation of the asker gives to the question asked of it", () => {
    const room = new Room();
    const haru = agent("haru", "wsp_main");
    const other = agent("haru", "wsp_release");
    const root = room.owner(haru);
    const work = room.given(haru, other, root, "Free the release branch");
    room.calls();
    expect(room.ask(other, work, haru).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ with: haru, question: true });
    // Only the conversation the question was asked of answers: agent and conversation both match.
    expect(answersQuestion(room.record(work), haru)).toBe(true);
    expect(answersQuestion(room.record(work), agent("haru", "wsp_third"))).toBe(false);
    room.apply(written(returnWork(room.ledger, { itemId: work, by: haru }), "t1"));
    expect(room.record(work)).toMatchObject({ with: other, question: false });
    expect(answeredBy(room.ledger, room.record(work))).toEqual(haru);
    expect(questionClosed(room.ledger, room.record(work))).toEqual({
      itemId: work,
      questionId: work,
      how: "answered",
      by: haru,
    });
  });

  // A question for the owner is its asking agent's in every session (pli_293d7c2c): another
  // session of that agent takes it back, as the session that asked would.
  it("names nothing when another session of the asker takes its question for the owner back", () => {
    const { room, work, question } = asking();
    const elsewhere = agent("sena", "wsp_main");
    room.apply(written(returnWork(room.ledger, { itemId: question, by: elsewhere }), "t1"));
    expect(room.record(question)).toMatchObject({ state: "done" });
    expect(answeredBy(room.ledger, room.record(question))).toBeNull();
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
  });

  it("names nothing when the asker takes up the owner's answer in its own turn", () => {
    const { room, work, question, turn } = asking();
    room.apply(written(room.answeredByOwner(sena, question, turn), "t1"));
    expect(room.record(question)).toMatchObject({ state: "done" });
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
    expect(answeredBy(room.ledger, room.record(question))).toBeNull();
  });

  // Orin, #1505 (Q1): taking up a record the owner stopped is `answered` too, but it gives the record
  // to whoever was stopped, who is not the worker that asked.
  it("names nothing when another agent takes up the stopped record the worker asked about", () => {
    const room = new Room();
    const root = room.owner(yuna);
    const work = room.given(yuna, sena, root, "Publish the patch");
    room.calls();
    expect(room.ask(sena, work, yuna).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ with: yuna, question: true });
    room.stop(yuna);
    expect(room.record(work)).toMatchObject({ with: { kind: "owner" }, stopped: yuna });
    const turn = room.owner(yuna);
    const taken = returnWork(room.ledger, { itemId: work, by: yuna, turnItemId: turn });
    room.apply(written(taken, "t1"));
    expect(room.ledger.causes.get(work)).toBe("answered");
    expect(room.record(work)).toMatchObject({ with: yuna, worker: sena, stopped: null });
    expect(answeredBy(room.ledger, room.record(work))).toBeNull();
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
  });

  it("names nothing once a later change by the answerer is not the answer", () => {
    const { room, work, question } = asking();
    // Juno answers as the owner's delegate (ADR-0765), and the call with the answer is made.
    const juno = agent("juno", "wsp_main");
    const answer = returnWork(room.ledger, { itemId: question, by: juno, ownerDelegate: true });
    room.apply(written(answer, "t1"));
    expect(room.record(question)).toMatchObject({ state: "done" });
    expect(questionClosed(room.ledger, room.record(work))).toMatchObject({ by: juno });
    expect(room.calls()).toEqual([`sena:${work}`]);
    // That turn gives Juno a check under the record; Juno's result calls Sena again, in a later write.
    const check = room.given(sena, juno, work, "Check the notes");
    room.end(sena, work);
    const result = { commit: null, branch: null, verdict: null, messageDigest: null };
    room.apply(
      written(
        finishWork(room.ledger, { itemId: check, by: juno, turnItemId: check, result, now: at }),
        "t2",
      ),
    );
    expect(room.pending().map(({ itemId }) => itemId)).toEqual([work]);
    expect(questionClosed(room.ledger, room.record(work))).toBeNull();
  });
});
