import { describe, expect, it } from "vitest";

import { boundedWrittenRecord } from "../src/owner-rule-written-bound.js";
import {
  claimWrittenCommits,
  finishWrittenCommit,
  firstWrittenRecord,
  withNewCommits,
  type WrittenRecord,
} from "../src/owner-rule-written-record.js";
import { takeWrittenBreaks } from "../src/owner-rule-written-told.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const EXPIRES = 5 * 60_000;

/** A record of `count` commits whose first was judged with `quotes` found. */
function judged(count: number, quotes: string[]): WrittenRecord {
  const commits = Array.from({ length: count }, (_, index) => ({
    hash: `c${index}`,
    previous: "base",
    branch: "main",
  }));
  const seen = withNewCommits(
    firstWrittenRecord("/w", "base", at(0)),
    commits.at(-1)!.hash,
    commits,
    at(1),
  );
  const { record, claimed } = claimWrittenCommits(seen, at(1), EXPIRES);
  const breaks = quotes.map((quote) => ({
    rule: { ruleId: "rule_a", text: "Owner rule rule_a:\n# Name values\n\nName each value." },
    path: "a.ts",
    quote,
    ruleWords: "Name each value.",
    reason: "It is a literal.",
  }));
  const judgment = { breaks, failed: [], tooLong: [], cleared: 0, undecided: 0 };
  return finishWrittenCommit(record, claimed[0]!, judgment, at(2));
}

describe("what a full record of written breaks keeps (ADR-0968)", () => {
  it("keeps the newest 128 commits and every one still to be checked", () => {
    const done = judged(130, []);
    const kept = boundedWrittenRecord(done).commits;
    expect(kept).toHaveLength(129);
    expect(kept[0]!.hash).toBe("c1");
    expect(boundedWrittenRecord(done).dropped).toMatchObject({ commits: 1, breaks: 0, untold: 0 });
  });

  it("keeps 64 breaks, drops those still to be told last, and counts what it dropped", () => {
    const quotes = Array.from({ length: 70 }, (_, index) => `q${index}`);
    const full = judged(1, quotes);
    expect(boundedWrittenRecord(judged(1, quotes.slice(0, 64))).dropped).toBeUndefined();
    const untold = boundedWrittenRecord(full);
    expect(untold.breaks.map(({ quote }) => quote)).toEqual(quotes.slice(6));
    expect(untold.dropped).toEqual({
      commits: 0,
      breaks: 6,
      untold: 6,
      open: 0,
      newestAt: at(2).toISOString(),
    });
    const late = new Set(quotes.slice(-6));
    const presence = ({ quote }: { quote: string }) =>
      late.has(quote) ? ("gone" as const) : ("not_looked" as const);
    const { record } = takeWrittenBreaks(
      full,
      { presence, lines: () => null, ended: () => false },
      at(3),
    );
    const settled = boundedWrittenRecord(record);
    expect(settled.breaks.map(({ quote }) => quote)).toEqual(quotes.slice(0, 64));
    expect(settled.dropped).toMatchObject({ breaks: 6, untold: 0 });
  });

  it("drops a told break that still stands after one a review ended, and counts it as open", () => {
    const { breaks, ...rest } = judged(
      1,
      Array.from({ length: 64 }, (_, index) => `q${index}`),
    );
    const told = { deliveredAt: at(3).toISOString() };
    const review = { state: "done" as const, attempts: 1, verdict: "no_break" as const };
    const answer = { kind: "not_a_break" as const, at: at(4).toISOString(), words: "allowed" };
    const extra = (id: string) => ({ ...breaks[0]!, id, quote: id });
    const full = (more: number) => ({
      ...rest,
      breaks: [
        { ...extra("standing"), ...told },
        { ...extra("cleared"), ...told, answer, review },
        ...breaks.slice(0, 62 + more),
      ],
    });
    const one = boundedWrittenRecord(full(1));
    expect(one.breaks[0]!.quote).toBe("standing");
    expect(one.dropped).toMatchObject({ breaks: 1, untold: 0, open: 0 });
    expect(boundedWrittenRecord(full(2)).dropped).toMatchObject({ breaks: 2, untold: 0, open: 1 });
  });
});
