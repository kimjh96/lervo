// ADR-0879: which ended questions a call tells. The store's order says what a call gave, so an
// answer is told once, also when the record waited for two questions or the call never arrived.
import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { askWork } from "../src/work-record-moves.js";
import { askOwner, untoldQuestions } from "../src/work-record-questions.js";
import { foldWorkLedger, type WorkLedgerEvent } from "../src/work-record.js";
import { agent, at, juno, Room, yuna } from "./work-record-fixture.js";

function working() {
  const room = new Room();
  const root = room.owner(yuna);
  room.calls();
  const work = room.given(yuna, juno, root);
  room.calls();
  const ask = (title: string): string => {
    const questionId = room.newId();
    const asked = askOwner(room.ledger, {
      itemId: work,
      questionId,
      by: juno,
      title,
      doneWhen: null,
      now: at,
    });
    expect(room.apply(asked).ok).toBe(true);
    return questionId;
  };
  const answer = (itemId: string): void => {
    expect(room.apply(returnWork(room.ledger, { itemId, by: yuna })).ok).toBe(true);
  };
  const event = (type: "called" | "undelivered", revision: number): void => {
    const code = type === "called" ? {} : { code: "session_failed" };
    const payload = { itemId: work, revision, ...code };
    room.ledger = foldWorkLedger(
      [{ type: `plan.work.${type}`, payload } as WorkLedgerEvent],
      room.ledger,
    );
  };
  const untold = (): string[] =>
    untoldQuestions(room.ledger, room.record(work)).map(({ itemId }) => itemId);
  return { room, work, ask, answer, event, untold };
}

describe("the questions a call tells", () => {
  it("are both of two open at once, though only the last one's end changed the record", () => {
    const { room, work, ask, answer, event, untold } = working();
    const [first, second] = [ask("A or B?"), ask("Which name?")];
    answer(second);
    answer(first);
    expect(untold()).toEqual([second, first]);
    event("called", room.record(work).revision);
    expect(untold()).toEqual([]);
  });

  it("are only those that ended after the call before", () => {
    const { room, work, ask, answer, event, untold } = working();
    answer(ask("A or B?"));
    event("called", room.record(work).revision);
    const next = ask("Which name?");
    expect(untold()).toEqual([]);
    answer(next);
    expect(untold()).toEqual([next]);
  });

  it("are told again when the call never arrived", () => {
    const { room, work, ask, answer, event, untold } = working();
    const question = ask("A or B?");
    answer(question);
    const { revision } = room.record(work);
    event("called", revision);
    event("undelivered", revision);
    expect(untold()).toEqual([question]);
  });

  it("are never missed when the record changed again before its call was written", () => {
    const { room, work, ask, answer, event, untold } = working();
    answer(ask("A or B?"));
    const { revision } = room.record(work);
    const next = ask("Which name?");
    answer(next);
    event("called", revision);
    expect(untold()).toContain(next);
  });
});

it("remembers the revision of a record's last ask, through its answer and the next change", () => {
  const { room, work, ask } = working();
  expect(room.ledger.askedRevision.get(work)).toBeUndefined();
  expect(room.apply(askWork(room.ledger, { itemId: work, by: juno })).ok).toBe(true);
  const { revision } = room.record(work);
  expect(room.ledger.askedRevision.get(work)).toBe(revision);
  expect(room.apply(returnWork(room.ledger, { itemId: work, by: yuna })).ok).toBe(true);
  expect(room.ledger.askedRevision.get(work)).toBe(revision);
  const question = ask("A or B?");
  expect(room.ledger.askedRevision.get(question)).toBe(room.record(question).revision);
});

it("remembers the last change that was not Lervo moving the record from a party that is gone", () => {
  const { room, work } = working();
  const { revision } = room.record(work);
  room.gone(juno, agent("lead"));
  expect(room.record(work).revision).toBeGreaterThan(revision);
  expect(room.ledger.actedRevision.get(work)).toBe(revision);
});
