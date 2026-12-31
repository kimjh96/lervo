import { describe, expect, it } from "vitest";

import type { WorkAgent } from "../src/work-record.js";
import {
  approvalsBeside,
  NO_PROBLEM_ANSWERS,
  problemQuestions,
  problemStands,
  unapprovedWords,
} from "../src/work-record-approval.js";
import { resultsLanded } from "../src/work-record-landed.js";
import { finishWork } from "../src/work-record-moves.js";
import { agent, at, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/**
 * pli_46e2931a: a pull request that carried several works was approved at its head in its own review
 * record, and each work it landed gave the same reviewer a review of that head again. On 2026-12-27
 * Bora had approved 32c5d7e84 in pli_11bb172e and was given pli_f43a6ba2 for it. Of the 60 such
 * reviews this repository ever started, 26 were of a head their reviewer had approved.
 */
const early = "6".repeat(40);
const head = "2".repeat(40);
const merge = "b".repeat(40);
const landed = { covering: new Map([[merge, [head]]]), before: new Map() };
const bora = agent("bora");

type Verdict = "approve" | "problem";

/** Juno's work, judged by Orin at `early`; `bundle` is the work whose review judges the head. */
function setting(first: Verdict = "approve") {
  const room = new Room();
  const root = room.owner(yuna);
  const work = room.given(yuna, juno, root);
  const bundle = room.given(yuna, haru, root);
  const judge = (on: string, by: WorkAgent, commit: string | null, verdict: Verdict) => {
    const review = room.review(on === bundle ? haru : juno, by, on, on);
    expect(room.done(by, review, commit, verdict).ok).toBe(true);
    return review;
  };
  const give = (commit = merge) => expect(room.done(juno, work, commit).ok).toBe(true);
  const holding = (commit = merge) =>
    unapprovedWords(room.ledger, room.record(work), commit, landed).map(({ holds }) => holds);
  const look = () => resultsLanded(room.ledger, new Set([merge]), { landed, now: at }).events;
  const own = judge(work, orin, early, first);
  return { room, work, bundle, own, judge, give, holding, look };
}

describe("an approval said on another record (pli_46e2931a)", () => {
  it("starts no review of a landed head its reviewer approved there, and names that approval", () => {
    const { room, work, bundle, judge, give, holding, look } = setting();
    const review = judge(bundle, orin, head, "approve");
    give();
    expect([holding(), look()]).toEqual([[], []]);
    expect(approvalsBeside(room.ledger, room.record(work), landed)).toEqual([
      { by: orin, commit: head, counts: true, before: false, on: review },
    ]);
  });

  it("counts an approval of the result's own commit, and names where it was said", () => {
    const { room, work, bundle, judge, give, holding } = setting();
    const review = judge(bundle, orin, merge, "approve");
    give();
    expect(holding()).toEqual([]);
    expect(approvalsBeside(room.ledger, room.record(work), landed)).toEqual([
      { by: orin, commit: merge, counts: true, before: false, on: review },
    ]);
  });

  it("counts it on a record that names no work it reviews", () => {
    const { room, give, holding } = setting();
    const asked = room.given(yuna, orin, null);
    expect(room.done(orin, asked, head, "approve").ok).toBe(true);
    give();
    expect(holding()).toEqual([]);
  });

  it("counts it whether it came before or after the word on this record", () => {
    const { bundle, work, judge, give, holding } = setting();
    judge(bundle, orin, head, "approve");
    // An approval of another commit takes back none.
    judge(work, orin, "7".repeat(40), "approve");
    give();
    expect(holding()).toEqual([]);
  });

  it("lets it answer an earlier problem on this record", () => {
    const { bundle, judge, give, holding } = setting("problem");
    judge(bundle, orin, head, "approve");
    give();
    expect(holding()).toEqual([]);
  });

  it("holds when the reviewer later finds a problem on this record", () => {
    const { bundle, work, judge, give, holding, look } = setting();
    judge(bundle, orin, head, "approve");
    judge(work, orin, null, "problem");
    give();
    expect(holding()).toEqual(["problem"]);
    expect(look().length).toBeGreaterThan(0);
  });

  it("holds after such a problem also when another commit was approved since", () => {
    const { bundle, work, judge, give, holding } = setting();
    judge(bundle, orin, head, "approve");
    judge(work, orin, "8".repeat(40), "problem");
    judge(work, orin, "9".repeat(40), "approve");
    give();
    expect(holding()).toEqual(["other"]);
  });

  it.each([
    ["the head", head],
    ["the merge that landed it", merge],
  ])("holds when the reviewer later finds a problem on %s in any record", (_, commit) => {
    const { bundle, judge, give, holding } = setting();
    judge(bundle, orin, head, "approve");
    judge(bundle, orin, commit, "problem");
    give();
    expect(holding()).toEqual(["other"]);
  });

  it("lets a later approval of the head answer a problem on it", () => {
    const { bundle, judge, give, holding } = setting();
    judge(bundle, orin, head, "problem");
    judge(bundle, orin, head, "approve");
    give();
    expect(holding()).toEqual([]);
  });

  it("counts no approval of a commit the result does not land", () => {
    const { bundle, judge, give, holding } = setting();
    judge(bundle, orin, "9".repeat(40), "approve");
    judge(bundle, orin, null, "approve");
    give();
    expect(holding()).toEqual(["other"]);
  });

  it("counts no approval of a review that was dropped, but still its problem", () => {
    const dropped = setting();
    const review = dropped.judge(dropped.bundle, orin, head, "approve");
    expect(dropped.room.drop(haru, review).ok).toBe(true);
    dropped.give();
    expect(dropped.holding()).toEqual(["other"]);

    const found = setting();
    found.judge(found.bundle, orin, head, "approve");
    const problem = found.judge(found.bundle, orin, head, "problem");
    found.room.drop(haru, problem);
    found.give();
    expect(found.holding()).toEqual(["other"]);
  });

  it("speaks for its own reviewer only", () => {
    const { bundle, judge, give, holding } = setting();
    judge(bundle, bora, head, "approve");
    give();
    expect(holding()).toEqual(["other"]);
  });

  it("counts no approval of the reviewer's own work", () => {
    const { room, bundle, judge, give, holding } = setting();
    judge(bundle, orin, head, "approve");
    room.hand(haru, bundle, orin);
    give();
    expect(holding()).toEqual(["other"]);
  });

  it("never lets the worker's own approval elsewhere close its work", () => {
    const { room, work, bundle, judge, holding } = setting();
    judge(bundle, orin, head, "approve");
    room.hand(juno, work, orin);
    expect(room.done(orin, work, merge).ok).toBe(true);
    expect(holding()).toEqual(["own"]);
    expect(
      approvalsBeside(room.ledger, room.record(work), landed).map(({ counts }) => counts),
    ).toEqual([false]);
  });

  it("keeps a review still open in the way", () => {
    const { room, work, bundle, judge, give, holding } = setting();
    judge(bundle, orin, head, "approve");
    give();
    room.review(juno, orin, work, work);
    expect(holding()).toEqual(["open"]);
  });

  it("names where an approval was said only when that was another record", () => {
    const { room, work, judge, give } = setting();
    judge(work, orin, head, "approve");
    give();
    expect(approvalsBeside(room.ledger, room.record(work), landed)).toEqual([
      { by: orin, commit: head, counts: true, before: false, on: null },
    ]);
  });
});

describe("the approval found by the commit it names", () => {
  it("names no other record for one said on this work before another commit's", () => {
    const { room, work, judge, give, holding } = setting();
    judge(work, orin, head, "approve");
    judge(work, orin, "7".repeat(40), "approve");
    give();
    expect(holding()).toEqual([]);
    expect(approvalsBeside(room.ledger, room.record(work), landed)).toEqual([
      { by: orin, commit: head, counts: true, before: false, on: null },
    ]);
  });

  it("lets a problem said at the same time as the approval stand", () => {
    const { room, bundle, own, give, holding } = setting("problem");
    const review = room.review(haru, orin, bundle, bundle);
    const { at: now } = room.record(own).verdicts[0]!;
    const result = { commit: head, branch: null, verdict: "approve", messageDigest: null } as const;
    const move = finishWork(room.ledger, {
      ...{ itemId: review, by: orin, turnItemId: review, now, result },
    });
    expect(room.apply(move).ok).toBe(true);
    give();
    expect(holding()).toEqual(["problem"]);
  });

  it("keeps each verdict of a commit once, whoever said it and whatever its record does next", () => {
    const { room, bundle, judge, give, holding } = setting();
    const first = judge(bundle, orin, head, "approve");
    const second = judge(bundle, bora, head, "approve");
    expect(room.done(haru, bundle, head).ok).toBe(true);
    give();
    expect(holding()).toEqual([]);
    expect(room.ledger.verdictsNaming.get(head)).toEqual([
      { itemId: first, index: 0 },
      { itemId: second, index: 0 },
    ]);
  });
});

describe("the problem a list shows, once another record's approval answers it", () => {
  const given = { agentId: orin.agentId, at: null };

  it("asks Git what the result lands, and ends the problem as the gate does", () => {
    const { room, work, own, bundle, judge, give, holding } = setting("problem");
    give();
    const record = () => room.record(own);
    const answers = { ...NO_PROBLEM_ANSWERS, landed };
    expect(problemStands(room.ledger, record(), given, answers)).toBe(true);
    judge(bundle, orin, head, "approve");
    expect(room.record(work).result?.commit).toBe(merge);
    expect(problemQuestions(room.ledger, record(), given)).toEqual([
      { problem: early, approved: [], result: merge },
    ]);
    expect(problemStands(room.ledger, record(), given, NO_PROBLEM_ANSWERS)).toBe(true);
    expect([problemStands(room.ledger, record(), given, answers), holding()]).toEqual([false, []]);
  });

  it("asks nothing when the approval names the result itself", () => {
    const { room, own, bundle, judge, give } = setting("problem");
    judge(bundle, orin, merge, "approve");
    give();
    expect(problemQuestions(room.ledger, room.record(own), given)).toEqual([]);
    expect(problemStands(room.ledger, room.record(own), given, NO_PROBLEM_ANSWERS)).toBe(false);
  });
});
