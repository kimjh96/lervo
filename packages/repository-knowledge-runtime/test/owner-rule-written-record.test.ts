import { describe, expect, it } from "vitest";

import type { WrittenJudgment } from "../src/owner-rule-written-judge.js";
import {
  claimWrittenCommits,
  finishWrittenCommit,
  firstWrittenRecord,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  undeliveredWrittenBreaks,
  withNewCommits,
  withOutsideHead,
  withUnlistedCommits,
  writtenBreakState,
  writtenCommitsWait,
  type WrittenLinePresence,
  type WrittenRecord,
} from "../src/owner-rule-written-record.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const EXPIRES = 5 * 60_000;
const commit = (hash: string, branch: string | null = "main") => ({
  hash,
  previous: "base",
  branch,
});
const nothing: WrittenJudgment = { breaks: [], failed: [], tooLong: [], cleared: 0, undecided: 0 };
const found = (quote: string, ruleId = "rule_a") => ({
  rule: { ruleId, text: "Owner rule rule_a:\n# Name values\n\nName each value." },
  path: "a.ts",
  quote,
  ruleWords: "Name each value.",
  reason: "It is a literal.",
});
const start = (hashes: string[]) =>
  withNewCommits(
    firstWrittenRecord("/w", "base", at(0)),
    hashes.at(-1)!,
    hashes.map((hash) => commit(hash)),
    at(1),
  );

/** A record whose one commit was judged on `main` with `quotes` found. */
function judged(quotes: string[]): WrittenRecord {
  const { record, claimed } = claimWrittenCommits(start(["c1"]), at(1), EXPIRES);
  const breaks = quotes.map((quote) => found(quote));
  return finishWrittenCommit(record, claimed[0]!, { ...nothing, breaks }, at(2));
}
const look = (presence: WrittenLinePresence = "present", ended = false) => ({
  presence: () => presence,
  ended: () => ended,
});
const states = (record: WrittenRecord) => record.breaks.map(writtenBreakState);

describe("the commits a checkout's record holds (ADR-0968)", () => {
  it("adds each commit once, and moves its look on", () => {
    const record = start(["c1", "c2"]);
    const again = withNewCommits(
      record,
      "c3",
      ["c1", "c2", "c3"].map((hash) => commit(hash)),
      at(3),
    );
    expect(again.commits.map(({ hash }) => hash)).toEqual(["c1", "c2", "c3"]);
    expect(again).toMatchObject({ head: "c3", lookedAt: at(3).toISOString() });
    // The commit the checkout was on when first seen was not written while Lervo looked.
    expect(withNewCommits(record, "base", [commit("base")], at(3)).commits).toHaveLength(3);
    const first = firstWrittenRecord("/w", "base", at(0));
    expect(withNewCommits(first, "base", [commit("base")], at(1)).commits).toEqual([]);
  });

  it("keeps its look and says since when Git could not list the commits, until it could", () => {
    const record = start(["c1"]);
    const failed = withUnlistedCommits(withUnlistedCommits(record, at(5)), at(6));
    expect(failed).toMatchObject({
      head: "c1",
      lookedAt: record.lookedAt,
      unlistedSince: at(5).toISOString(),
      updatedAt: at(6).toISOString(),
    });
    expect(withNewCommits(failed, "c2", [commit("c2")], at(7))).not.toHaveProperty("unlistedSince");
  });

  it("claims four at a time, never one another check holds, until that claim expires", () => {
    const first = claimWrittenCommits(start(["1", "2", "3", "4", "5"]), at(1), EXPIRES);
    expect(first.claimed.map(({ hash }) => hash)).toEqual(["1", "2", "3", "4"]);
    const second = claimWrittenCommits(first.record, at(2), EXPIRES);
    expect(second.claimed.map(({ hash }) => hash)).toEqual(["5"]);
    expect(writtenCommitsWait(second.record, at(2), EXPIRES)).toBe(false);
    expect(writtenCommitsWait(second.record, at(6), EXPIRES)).toBe(true);
    const third = claimWrittenCommits(second.record, at(6), EXPIRES);
    expect(third.claimed.map(({ attempts }) => attempts)).toEqual([2, 2, 2, 2]);
    // The first check's late answer is not taken for the second's claim.
    expect(finishWrittenCommit(third.record, first.claimed[0]!, nothing, at(7))).toBe(third.record);
    // Stopped on its last attempt: said to be unread, never passed.
    const last = claimWrittenCommits(third.record, at(20), EXPIRES);
    expect(last.record.commits.filter(({ unread }) => unread)).toHaveLength(4);
  });

  it("tries the files of a failed call once more, then counts them as not read", () => {
    const first = claimWrittenCommits(start(["c1"]), at(1), EXPIRES);
    const failed = { ...nothing, failed: ["b.ts"], tooLong: ["big.json"], cleared: 1 };
    const waiting = finishWrittenCommit(first.record, first.claimed[0]!, failed, at(2));
    expect(waiting.commits[0]).toMatchObject({
      state: "waiting",
      only: ["b.ts"],
      unchecked: { files: 1, named: ["big.json"] },
    });
    const second = claimWrittenCommits(waiting, at(3), EXPIRES);
    const again = { ...failed, tooLong: [] };
    const done = finishWrittenCommit(second.record, second.claimed[0]!, again, at(4));
    expect(done.commits[0]).toMatchObject({
      state: "done",
      unread: false,
      cleared: 2,
      unchecked: { files: 2, named: ["big.json", "b.ts"] },
    });
  });

  it("says a commit that could not be read twice is unread", () => {
    let record = start(["c1"]);
    for (const minute of [1, 2]) {
      const claim = claimWrittenCommits(record, at(minute), EXPIRES);
      record = finishWrittenCommit(claim.record, claim.claimed[0]!, null, at(minute));
    }
    expect(record.commits[0]).toMatchObject({ state: "done", unread: true });
  });

  it("does not add a break of a line an open one names, and adds it again once that was corrected", () => {
    const once = judged(["wait(500)"]);
    const next = (record: WrittenRecord) => {
      const claim = claimWrittenCommits(
        withNewCommits(record, "c2", [commit("c2")], at(3)),
        at(3),
        EXPIRES,
      );
      const breaks = [found("wait(500)")];
      return finishWrittenCommit(claim.record, claim.claimed[0]!, { ...nothing, breaks }, at(4));
    };
    expect(next(once).breaks).toHaveLength(1);
    const { record } = takeWrittenBreaks(once, look("gone"), at(3));
    expect(states(next(record))).toEqual(["gone_before_delivery", "undelivered"]);
  });

  it("names the branch its commit was made on, and adds the line of another branch until told", () => {
    const again = (record: WrittenRecord) => {
      const seen = withNewCommits(record, "c2", [commit("c2", "side")], at(3));
      const { record: held, claimed } = claimWrittenCommits(seen, at(3), EXPIRES);
      const breaks = [found("1")];
      return finishWrittenCommit(held, claimed[0]!, { ...nothing, breaks }, at(4));
    };
    const untold = again(judged(["1"]));
    expect(untold.breaks.map(({ branch }) => branch)).toEqual(["main", "side"]);
    expect(again(takeWrittenBreaks(judged(["1"]), look(), at(3)).record).breaks).toHaveLength(1);
  });
});

describe("what Git said of the HEAD a break waits on (ADR-0968)", () => {
  it("adds up at one HEAD, begins again at another, and holds only commits a break names", () => {
    const one = judged(["1"]);
    const two = { ...one, breaks: [...one.breaks, { ...one.breaks[0]!, id: "2", commit: "c2" }] };
    const kept = withOutsideHead(two, { head: "h", commits: ["c1", "gone"] });
    expect(kept).toEqual({ ...two, outside: { head: "h", commits: ["c1"] } });
    const both = withOutsideHead(kept, { head: "h", commits: ["c2"] });
    expect(both.outside).toEqual({ head: "h", commits: ["c1", "c2"] });
    const moved = withOutsideHead(both, { head: "i", commits: ["c2"] });
    expect(moved.outside).toEqual({ head: "i", commits: ["c2"] });
  });

  it("changes nothing when Git said nothing, or nothing new", () => {
    const record = withOutsideHead(judged(["1"]), { head: "h", commits: ["c1"] });
    expect(withOutsideHead(record, null)).toBe(record);
    expect(withOutsideHead(record, { head: "i", commits: [] })).toBe(record);
    expect(withOutsideHead(record, { head: "h", commits: ["c1"] })).toBe(record);
  });
});

describe("what becomes of a written break (ADR-0968)", () => {
  it("tells three at a time, and each once", () => {
    const record = judged(["1", "2", "3", "4"]);
    const first = takeWrittenBreaks(record, look(), at(3));
    expect(first.taken.map(({ quote }) => quote)).toEqual(["1", "2", "3"]);
    const second = takeWrittenBreaks(first.record, look(), at(4));
    expect(second.taken.map(({ quote }) => quote)).toEqual(["4"]);
    expect(takeWrittenBreaks(second.record, look(), at(5)).record).toBe(second.record);
  });

  it("does not tell a line already gone, a rule that ended, or one not looked at", () => {
    const record = judged(["1"]);
    const gone = takeWrittenBreaks(record, look("gone"), at(3));
    expect([gone.taken, states(gone.record)]).toEqual([[], ["gone_before_delivery"]]);
    const ended = takeWrittenBreaks(record, look("present", true), at(3));
    expect([ended.taken, states(ended.record)]).toEqual([[], ["rule_ended"]]);
    const other = takeWrittenBreaks(record, look("not_looked"), at(3));
    expect(other.record).toBe(record);
    expect(undeliveredWrittenBreaks(other.record)).toHaveLength(1);
    // A file that cannot be read is told: only a line seen gone is not.
    expect(takeWrittenBreaks(record, look("unknown"), at(3)).taken).toHaveLength(1);
  });

  it("is undelivered again when the hook that took it gave no answer", () => {
    const { record, taken } = takeWrittenBreaks(judged(["1"]), look(), at(3));
    expect(states(returnWrittenBreaks(record, taken))).toEqual(["undelivered"]);
  });

  it("is corrected in the turn, corrected later, or left, by when its line went", () => {
    const { record } = takeWrittenBreaks(judged(["1"]), look(), at(3));
    expect(states(record)).toEqual(["delivered"]);
    expect(settleWrittenBreaks(record, () => "unknown", at(4))).toBe(record);
    expect(settleWrittenBreaks(record, () => "not_looked", at(4))).toBe(record);
    expect(states(settleWrittenBreaks(record, () => "gone", at(4)))).toEqual(["corrected_in_turn"]);
    const left = settleWrittenBreaks(record, () => "present", at(4));
    expect(states(left)).toEqual(["left"]);
    expect(settleWrittenBreaks(left, () => "present", at(5))).toBe(left);
    expect(states(settleWrittenBreaks(left, () => "gone", at(5)))).toEqual(["corrected_later"]);
  });
});
