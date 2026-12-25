import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { askOwner } from "../src/work-record-questions.js";
import { restsWithOwner } from "../src/work-record-rests.js";
import { continueParty } from "../src/work-record-turns.js";
import { handWait } from "../src/work-record-waits.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { agent, at, Room } from "./work-record-fixture.js";

/** ADR-0879: what only the owner's word can move, and where it goes on when its conversation closes. */
const main = "wsp_main";
const sub = "wsp_sub";
const yuna = agent("yuna", main);
const noel = agent("noel", sub);
const noelAbove = agent("noel", main);
const juno = agent("juno", sub);

function asks(room: Room, by: WorkAgent, itemId: string): string {
  const questionId = room.newId();
  const move = room.apply(
    askOwner(room.ledger, { itemId, questionId, by, title: "A or B?", doneWhen: null, now: at }),
  );
  if (!move.ok) throw new Error(move.code);
  return questionId;
}

/** Noel has work in the sub-conversation; Yuna's own turn is over. */
function working() {
  const room = new Room();
  const work = room.given(yuna, noel, null, "Fix the names");
  room.calls();
  return { room, work };
}

const rests = (room: Room, itemId: string) => restsWithOwner(room.ledger, room.record(itemId));

describe("a record that only the owner's word can move (ADR-0879)", () => {
  it("is a question, the record above it, and work after that one", () => {
    const { room, work } = working();
    const later = room.assign(yuna, noel, null, "Then the icons", [work]);
    if (!later.ok) throw new Error(later.code);
    expect(rests(room, work)).toBe(false);
    const question = asks(room, noel, work);
    expect([question, work, later.itemId].map((itemId) => rests(room, itemId))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("is not work that also waits for an agent", () => {
    const { room, work } = working();
    asks(room, noel, work);
    const step = room.given(noel, juno, work, "One more step");
    room.calls();
    expect(rests(room, work)).toBe(false);
    // Its result is shown with the work above it, so nothing but the answer is left.
    room.done(juno, step);
    room.calls();
    expect([step, work].map((itemId) => rests(room, itemId))).toEqual([true, true]);
  });

  it("is not work whose call is still to come", () => {
    const room = new Room();
    const work = room.given(yuna, noel, null, "Fix the names");
    asks(room, noel, work);
    // It waits for the answer, so it makes no call; an answer makes one.
    expect(rests(room, work)).toBe(true);
    const plain = room.given(yuna, noel, null, "Not started");
    expect(rests(room, plain)).toBe(false);
  });

  it("is not work its worker handed Lervo a wait on", () => {
    const { room, work } = working();
    asks(room, noel, work);
    const until = new Date(Date.parse(at) + 3_600_000).toISOString();
    room.apply(handWait(room.ledger, { itemId: work, agent: noel, on: "time", now: at, until }));
    expect(rests(room, work)).toBe(false);
  });

  it("is not work the owner stopped", () => {
    const { room, work } = working();
    room.stop(noel);
    expect(room.record(work).stopped).not.toBeNull();
    expect(rests(room, work)).toBe(false);
  });
});

describe("work that waits for the owner when its conversation closes (ADR-0879)", () => {
  it("goes on with the same agent above, and the owner's answer reaches it there", () => {
    const { room, work } = working();
    const question = asks(room, noel, work);
    room.end(noel, work);
    room.calls();
    room.apply(continueParty(room.ledger, { party: noel, to: noelAbove }));
    expect(room.record(work)).toMatchObject({
      state: "open",
      requester: yuna,
      worker: noelAbove,
      with: noelAbove,
    });
    expect(room.record(question)).toMatchObject({
      state: "open",
      question: true,
      requester: noelAbove,
      worker: noelAbove,
      with: OWNER,
    });
    // Closing calls nobody.
    expect(room.calls()).toEqual([]);
    const turn = room.owner(yuna);
    room.calls();
    const answer = room.apply(
      returnWork(room.ledger, { itemId: question, by: yuna, turnItemId: turn }),
    );
    expect(answer.ok).toBe(true);
    expect(room.record(question).state).toBe("done");
    const [call] = room.pending();
    expect(call).toMatchObject({ itemId: work, agent: noelAbove });
  });

  it("gives nothing more to the agent in the closed conversation", () => {
    const { room, work } = working();
    asks(room, noel, work);
    room.apply(continueParty(room.ledger, { party: noel, to: noelAbove }));
    expect(room.assign(yuna, noel, null)).toMatchObject({ ok: false, code: "work_worker_gone" });
    expect(room.assign(yuna, noelAbove, null)).toMatchObject({ ok: true });
  });
});
