import { describe, expect, it } from "vitest";

import { ownersWork } from "../src/work-record-owner.js";
import { askOwner } from "../src/work-record-questions.js";
import { OWNER, type WorkAgent } from "../src/work-record.js";
import { agent, at, Room } from "./work-record-fixture.js";

/**
 * pli_293d7c2c: the agent that asked the owner may withdraw its question, or close the record with
 * a commit, from any of its sessions. Replays pli_f8456c4b: Haru asked the owner from the
 * sub-conversation, #1093 (63786d03c) made the question moot, and from the main conversation every
 * `done`, `return`, and `drop` was refused with `work_not_yours`, so the record stayed in the
 * owner's list.
 */
const sub = "wsp_0832764b";
const main = "wsp_91cfa555";
const haruSub = agent("haru", sub);
const haruMain = agent("haru", main);
const yuna = agent("yuna", main);
const bora = agent("bora", sub);
const MERGE = "63786d03c";

/** Haru's own follow-up work in the sub-conversation, asked of the owner on the same record. */
function stuck() {
  const room = new Room();
  const work = room.given(haruSub, haruSub, null, "Follow-up to #1075");
  room.calls();
  expect(room.ask(haruSub, work, OWNER).ok).toBe(true);
  expect(room.record(work)).toMatchObject({ with: OWNER, question: true });
  return { room, work };
}

const ownerList = (room: Room) => ownersWork(room.ledger, at).map(({ record }) => record.itemId);

/** Haru asks the owner with a question record under its work. */
function questionRecord() {
  const room = new Room();
  const work = room.given(yuna, haruSub, null, "Resolve the ADE doc conflicts");
  room.calls();
  const move = room.apply(
    askOwner(room.ledger, {
      itemId: work,
      questionId: room.newId(),
      by: haruSub,
      title: "A or B?",
      doneWhen: null,
      now: at,
    }),
  );
  if (!move.ok) throw new Error(move.code);
  return { room, work, question: move.itemId };
}

describe("the asker withdraws or closes its own owner question (pli_293d7c2c)", () => {
  it("closes pli_f8456c4b with the merge commit from the main conversation", () => {
    const { room, work } = stuck();
    expect(ownerList(room)).toEqual([work]);
    expect(room.done(haruMain, work, MERGE, null, null).ok).toBe(true);
    expect(room.record(work)).toMatchObject({
      state: "done",
      question: false,
      result: { commit: MERGE },
      // The record stays with the conversation that did the work.
      worker: haruSub,
    });
    expect(ownerList(room)).toEqual([]);
  });

  it("withdraws the question from another session, giving the move back to the session that asked", () => {
    const { room, work } = stuck();
    expect(room.send(haruMain, work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ state: "open", with: haruSub, question: false });
    expect(ownerList(room)).toEqual([]);
    expect(room.calls()).toEqual([`haru:${work}`]);
  });

  it("drops its own record from another session", () => {
    const { room, work } = stuck();
    expect(room.drop(haruMain, work).ok).toBe(true);
    expect(room.record(work).state).toBe("cancelled");
    expect(ownerList(room)).toEqual([]);
  });

  it("closes, withdraws, or drops from the session that asked as well", () => {
    for (const act of ["done", "send", "drop"] as const) {
      const { room, work } = stuck();
      const move =
        act === "done" ? room.done(haruSub, work, MERGE, null, null) : room[act](haruSub, work);
      expect(move.ok).toBe(true);
      expect(ownerList(room)).toEqual([]);
    }
  });

  it("ends a question record that is moot, from any session of the asker", () => {
    for (const by of [haruSub, haruMain]) {
      const { room, work, question } = questionRecord();
      expect(ownerList(room)).toEqual([question]);
      expect(room.send(by, question).ok).toBe(true);
      expect(room.record(question)).toMatchObject({ state: "done", question: false });
      expect(room.record(work).state).toBe("open");
      expect(ownerList(room)).toEqual([]);
    }
    const { room, question } = questionRecord();
    expect(room.done(haruMain, question, MERGE, null, null).ok).toBe(true);
    expect(room.record(question)).toMatchObject({ state: "done", result: { commit: MERGE } });
  });

  it("refuses another agent and the owner's stop as before", () => {
    const { room, work } = stuck();
    const others: WorkAgent[] = [bora, agent("juno", sub), agent("bora", main)];
    for (const by of others) {
      expect(room.done(by, work, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
      expect(room.send(by, work)).toMatchObject({ code: "work_not_yours" });
      expect(room.drop(by, work)).toMatchObject({ code: "work_not_yours" });
    }
    // A record the owner stopped waits for the owner's word, not for an answer.
    const stopped = new Room();
    const held = stopped.given(haruSub, haruSub, null, "Held");
    stopped.stop(haruSub);
    expect(stopped.record(held)).toMatchObject({ with: OWNER });
    expect(stopped.done(haruMain, held, MERGE, null, null)).toMatchObject({
      code: "work_not_yours",
    });
    expect(stopped.send(haruMain, held)).toMatchObject({ code: "work_not_yours" });
  });

  it("lets an agent above that passed the question on answer it from another session", () => {
    const room = new Room();
    const work = room.given(yuna, haruSub, null, "Ask up");
    room.calls();
    room.ask(haruSub, work, yuna);
    expect(room.ask(yuna, work, OWNER).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ with: OWNER, question: true });
    const yunaElsewhere = agent("yuna", "wsp_other");
    expect(room.send(yunaElsewhere, work).ok).toBe(true);
    expect(room.record(work)).toMatchObject({ with: haruSub, question: false });
    // Yuna asked, but the record is not hers to finish.
    const again = stuck();
    expect(again.room.done(yunaElsewhere, again.work, MERGE, null, null)).toMatchObject({
      code: "work_not_yours",
    });
  });

  // pli_7e2254ad: Eren asked the owner with question records pli_5eb37bf7, pli_5931380f,
  // pli_cab4a8c1, and pli_a49be068, and the conversations that asked were removed on 2026-12-06.
  // The removal gave each record's requester to the owner and left its worker the removed
  // session, so Eren's `drop` was refused with `work_not_yours` and `return` with
  // `work_worker_gone`, and the records stayed in the owner's list.
  it("ends its question record after the conversation that asked was removed", () => {
    const leads = [haruSub, yuna];
    for (const lead of leads)
      for (const act of ["drop", "send", "done"] as const) {
        const { room, work, question } = questionRecord();
        room.gone(haruSub, lead);
        expect(room.record(question)).toMatchObject({
          requester: lead === haruSub ? OWNER : yuna,
          worker: haruSub,
          with: OWNER,
          question: true,
        });
        expect(ownerList(room)).toEqual([question]);
        const move =
          act === "done"
            ? room.done(haruMain, question, MERGE, null, null)
            : room[act](haruMain, question);
        expect(move).toMatchObject({ ok: true });
        // A result goes to the requester the removal gave the record, as any `done` does.
        const toLead = act === "done" && lead === yuna;
        expect(room.record(question)).toMatchObject(
          toLead
            ? { state: "open", with: yuna, result: { commit: MERGE } }
            : { state: act === "drop" ? "cancelled" : "done" },
        );
        expect(room.record(work).state).toBe("open");
        expect(ownerList(room)).toEqual([]);
      }
  });

  it("gives no one else the question record after the conversation that asked was removed", () => {
    const { room, question } = questionRecord();
    room.gone(haruSub, haruSub);
    for (const by of [bora, agent("juno", main), agent("bora", main)]) {
      expect(room.done(by, question, MERGE, null, null)).toMatchObject({ code: "work_not_yours" });
      expect(room.send(by, question)).toMatchObject({ code: "work_not_yours" });
      expect(room.drop(by, question)).toMatchObject({ code: "work_not_yours" });
    }
    // Work another agent gave stays theirs to drop while its worker asks the owner on it.
    const given = new Room();
    const work = given.given(yuna, haruSub, null, "Yuna's work");
    given.calls();
    expect(given.ask(haruSub, work, OWNER).ok).toBe(true);
    for (const by of [haruSub, haruMain])
      expect(given.drop(by, work)).toMatchObject({ code: "work_not_yours" });
    given.gone(haruSub, haruSub);
    expect(given.drop(haruMain, work)).toMatchObject({ code: "work_not_yours" });
    room.stop(haruMain);
    expect(room.drop(haruMain, question)).toMatchObject({ code: "work_you_are_stopped" });
    expect(room.send(haruMain, question)).toMatchObject({ code: "work_you_are_stopped" });
    expect(ownerList(room)).toEqual([question]);
  });
});
