import { describe, expect, it } from "vitest";

import {
  approvalsBeside,
  NOTHING_LANDED,
  unapprovedWords,
  type WorkLanded,
} from "../src/work-record-approval.js";
import { landedRanges, resultsLanded } from "../src/work-record-landed.js";
import { finishWork } from "../src/work-record-moves.js";
import type { WorkAgent } from "../src/work-record.js";
import { agent, at, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_66fd2b3d: Orin approved the first commit of one work, which landed. Bora approved the second,
 * made on a main that held the first. Both landed, and nobody could take the result (pli_df357e76).
 */
const FIRST = "7".repeat(40);
const SECOND = "f".repeat(40);
const bora = agent("bora");
const firstLanded: WorkLanded = { ...NOTHING_LANDED, before: new Map([[SECOND, [FIRST]]]) };

type Said = readonly [by: WorkAgent, commit: string, verdict: "approve" | "problem"];

/** Juno's work with these verdicts, given back with `commit`. */
function given(said: readonly Said[], commit: string | null = SECOND) {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  for (const [by, on, verdict] of said) {
    const review = room.review(yuna, by, root, work);
    expect(room.done(by, review, on, verdict).ok).toBe(true);
  }
  expect(room.done(juno, work, commit).ok).toBe(true);
  const holding = (landed: WorkLanded) =>
    unapprovedWords(room.ledger, room.record(work), SECOND, landed).map(
      ({ by, holds }) => `${by.kind === "agent" ? by.agentId : by.kind} ${holds}`,
    );
  return { room, root, work, holding };
}

const both: readonly Said[] = [
  [orin, FIRST, "approve"],
  [bora, SECOND, "approve"],
];

describe("a result whose first approved part had landed before the rest (pli_66fd2b3d)", () => {
  it("closes at the requester's turn end once another reviewer approved the rest", () => {
    const { room, root, work, holding } = given(both);
    expect(holding(NOTHING_LANDED)).toEqual(["agt_orin other"]);
    expect(holding(firstLanded)).toEqual([]);
    room.end(yuna, root, { landed: firstLanded });
    expect(room.record(work).state).toBe("done");
  });

  it("is taken on the commit its requester names when the result names none", () => {
    const { room, root, work } = given(both, null);
    const take = (landed: WorkLanded) =>
      finishWork(room.ledger, {
        itemId: work,
        by: yuna,
        turnItemId: root,
        result: { commit: SECOND, branch: "main", verdict: null, messageDigest: null },
        now: at,
        landed,
        onMain: true,
      });
    expect(take(NOTHING_LANDED)).toMatchObject({ ok: false, code: "work_not_approved" });
    expect(take(firstLanded).ok).toBe(true);
  });

  it("stays open while nobody approved the rest, and asks the first reviewer for it", () => {
    const { room, holding } = given([[orin, FIRST, "approve"]]);
    expect(holding(firstLanded)).toEqual(["agt_orin other"]);
    expect(landedRanges(room.ledger, new Set([SECOND]), firstLanded)).toEqual([
      { approved: FIRST, head: SECOND },
    ]);
  });

  it("stays open when the other approval is of a commit that is not the result's", () => {
    const { holding } = given([
      [orin, FIRST, "approve"],
      [bora, "e".repeat(40), "approve"],
    ]);
    expect(holding(firstLanded)).toEqual(["agt_orin other", "agt_bora other"]);
  });

  it("stays open while a reviewer's last word on the first part is a problem", () => {
    const { holding } = given([
      [orin, FIRST, "problem"],
      [bora, SECOND, "approve"],
    ]);
    expect(holding(firstLanded)).toEqual(["agt_orin problem"]);
  });

  it("starts no review of what landed, and names the approval of the first part", () => {
    const { room, work } = given(both);
    const onMain = new Set([SECOND]);
    const look = (landed: WorkLanded) =>
      resultsLanded(room.ledger, onMain, { landed, now: at }).events;
    expect(look(NOTHING_LANDED)).not.toEqual([]);
    expect(look(firstLanded)).toEqual([]);
    expect(approvalsBeside(room.ledger, room.record(work), firstLanded)).toEqual([
      { by: orin, commit: FIRST, counts: false, before: true, on: null },
    ]);
  });
});
