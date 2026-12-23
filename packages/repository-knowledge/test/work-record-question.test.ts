import { describe, expect, it } from "vitest";

import { returnWork } from "../src/work-record-answers.js";
import { ownersWork } from "../src/work-record-owner.js";
import { askOwner } from "../src/work-record-questions.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { agent, at, Room } from "./work-record-fixture.js";

/**
 * pli_98646d07 (2): a question for the owner is a record of its own, and work that waits for the
 * answer is assigned `--after` it, so it starts by itself when the owner answers.
 */
const main = "wsp_main";
const sub = "wsp_ade_conflicts";
const yuna = agent("yuna", main);

function asked(room: Room, by: WorkAgent, itemId: string, title: string | null = "A or B?") {
  const questionId = room.newId();
  return room.apply(
    askOwner(room.ledger, { itemId, questionId, by, title, doneWhen: null, now: at }),
  );
}

/** Yuna gives the asker work in its sub-conversation, and the asker's turn takes it. */
function working(asker: WorkAgent) {
  const room = new Room();
  const root = room.owner(yuna);
  room.calls();
  const work = room.given(yuna, asker, root, "Resolve the ADE doc conflicts");
  expect(room.calls()).toEqual([`${asker.agentId.slice(4)}:${work}`]);
  return { room, root, work };
}

/** Mira asks the owner, gives Eren the menu work after the answer, and ends her turn. */
function menuWaits(asker: WorkAgent, implementer: WorkAgent) {
  const { room, root, work } = working(asker);
  const question = asked(room, asker, work);
  if (!question.ok) throw new Error(question.code);
  const menu = room.assign(asker, implementer, null, "Implement the approved menu", [
    question.itemId,
  ]);
  if (!menu.ok) throw new Error(menu.code);
  room.end(asker, work);
  return { room, root, work, question: question.itemId, menu: menu.itemId };
}

// Every role asks and waits the same way: nothing in the records depends on the role.
const roles: readonly (readonly [string, string])[] = [
  ["mira", "eren"],
  ["juno", "noel"],
  ["sena", "bora"],
  ["haru", "orin"],
];

describe("a question for the owner is a record (pli_98646d07)", () => {
  it("is its own record, with the owner, under the record asked about", () => {
    const mira = agent("mira", sub);
    const { room, work } = working(mira);
    const move = asked(room, mira, work, "Menu shadow: A or B?");
    expect(move.ok).toBe(true);
    if (!move.ok) return;
    const question = room.record(move.itemId);
    expect(question).toMatchObject({
      title: "Menu shadow: A or B?",
      doneWhen: "The owner answers.",
      requester: mira,
      worker: mira,
      with: OWNER,
      parentId: work,
      question: true,
      state: "open",
    });
    expect(room.ledger.questions.has(move.itemId)).toBe(true);
    // The record asked about stays with Mira and waits; it is not the question.
    expect(room.record(work)).toMatchObject({ with: mira, question: false });
    expect(
      ownersWork(room.ledger, at).map(({ record, reason }) => [record.itemId, reason]),
    ).toEqual([[move.itemId, "question"]]);
    // Without a title it is named after the record asked about.
    const unnamed = asked(room, mira, work, null);
    expect(unnamed.ok && room.record(unnamed.itemId).title).toBe(
      "Resolve the ADE doc conflicts " + work,
    );
  });

  it.each(roles)(
    "starts %s's chained work for %s by itself when the owner answers",
    (askerName, implementerName) => {
      const asker = agent(askerName, sub);
      const implementer = agent(implementerName, sub);
      const { room, work, question, menu } = menuWaits(asker, implementer);
      // Nothing is called while the owner has not answered, and nothing went up.
      expect(room.calls()).toEqual([]);
      expect(room.record(work)).toMatchObject({ with: asker, again: false });
      // The owner answers the asker, who takes the answer up in that turn.
      const turn = room.owner(asker);
      room.calls();
      expect(room.answeredByOwner(asker, question, turn).ok).toBe(true);
      expect(room.record(question)).toMatchObject({ state: "done", question: false });
      expect(room.calls()).toEqual([`${implementerName}:${menu}`]);
      // The asker's record goes on once the chained work brings its result.
      room.done(implementer, menu);
      expect(room.calls()).toEqual([`${askerName}:${work}`]);
    },
  );

  it("starts the chained work when an agent above answers for the owner", () => {
    const mira = agent("mira", sub);
    const eren = agent("eren", sub);
    const { room, question, menu } = menuWaits(mira, eren);
    expect(room.apply(returnWork(room.ledger, { itemId: question, by: yuna })).ok).toBe(true);
    expect(room.record(question).state).toBe("done");
    expect(room.calls()).toEqual([`eren:${menu}`]);
  });

  it("lets the chained work go on when the question is dropped", () => {
    const mira = agent("mira", sub);
    const eren = agent("eren", sub);
    const { room, question, menu } = menuWaits(mira, eren);
    room.drop(mira, question);
    expect(room.calls()).toEqual([`eren:${menu}`]);
  });

  it("makes no second record for the same question", () => {
    const mira = agent("mira", sub);
    const { room, work } = working(mira);
    const first = asked(room, mira, work);
    const second = asked(room, mira, work);
    expect(second).toMatchObject({ ok: true, events: [] });
    expect(first.ok && second.ok && second.itemId).toBe(first.ok && first.itemId);
  });

  it("asks the open question again when the ask says something new (pli_eb6c143a)", () => {
    const mira = agent("mira", sub);
    const { room, work } = working(mira);
    const first = asked(room, mira, work);
    if (!first.ok) throw new Error(first.code);
    const again = (news: { newWords?: boolean; doneWhen: string | null }) =>
      room.apply(
        askOwner(room.ledger, {
          itemId: work,
          questionId: room.newId(),
          by: mira,
          title: "A or B?",
          now: at,
          ...news,
        }),
      );
    expect(again({ newWords: true, doneWhen: null })).toMatchObject({ itemId: first.itemId });
    expect(room.record(first.itemId)).toMatchObject({
      revision: 2,
      doneWhen: "The owner answers.",
      with: OWNER,
      question: true,
    });
    // Words are kept at the revision of the last ask, so the reader finds the new ones.
    expect(room.ledger.askedRevision.get(first.itemId)).toBe(2);
    again({ doneWhen: "The owner names one" });
    expect(room.record(first.itemId)).toMatchObject({
      revision: 3,
      doneWhen: "The owner names one",
    });
    expect(again({ doneWhen: "The owner names one" })).toMatchObject({ events: [] });
    expect([...room.ledger.questions]).toEqual([first.itemId]);
  });

  it("passes a question on to the owner on the same record when the asker is not its worker", () => {
    const mira = agent("mira", sub);
    const { room, work } = working(mira);
    room.ask(mira, work, yuna);
    const move = asked(room, yuna, work);
    expect(move).toMatchObject({ ok: true, itemId: work });
    expect(room.record(work)).toMatchObject({ with: OWNER, question: true });
    expect(room.ledger.questions.size).toBe(0);
  });

  it("refuses a question on a record that is not the asker's move", () => {
    const mira = agent("mira", sub);
    const eren = agent("eren", sub);
    const { room, work } = working(mira);
    expect(asked(room, eren, work)).toMatchObject({ ok: false, code: "work_not_yours" });
  });
});
