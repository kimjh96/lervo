import type {
  WrittenBreak,
  WrittenCommit,
  WrittenRecord,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { formatWrittenBreakSummary, writtenBreakSummary } from "../src/written-break-report.js";

const at = "2026-12-25T10:00:00.000Z";
const before = "2026-12-23T10:00:00.000Z";
const commit = (hash: string, fields: Partial<WrittenCommit> = {}): WrittenCommit => ({
  hash,
  previous: null,
  branch: "main",
  state: "done",
  seenAt: at,
  attempts: 1,
  unchecked: { files: 0, named: [] },
  unread: false,
  cleared: 0,
  undecided: 0,
  ...fields,
});
const found = (quote: string, fields: Partial<WrittenBreak> = {}): WrittenBreak => ({
  id: quote,
  ruleId: "rule_values",
  rule: "Name values.",
  ruleWords: "Name values.",
  path: "a.ts",
  quote,
  reason: "It is a literal.",
  commit: "c1",
  branch: "main",
  foundAt: at,
  ...fields,
});
const told = { deliveredAt: "2026-12-25T10:01:00.000Z", turnEndedAt: "2026-12-25T10:05:00.000Z" };
const record: WrittenRecord = {
  schemaVersion: 1,
  checkout: "/w",
  head: "c1",
  lookedAt: at,
  commits: [
    commit("old", { seenAt: before }),
    commit("c1", { unchecked: { files: 2, named: ["b.ts"] }, cleared: 3, undecided: 1 }),
    commit("c2", { state: "waiting" }),
    commit("c3", { unread: true }),
  ],
  breaks: [
    found("old", { foundAt: before }),
    found("fixed", { ...told, goneAt: told.turnEndedAt }),
    found("left", { ...told, leftOut: true }),
    found("kept", {
      ...told,
      answer: { kind: "not_a_break", at, words: "E3 allows it" },
      review: { state: "done", attempts: 1, verdict: "no_break", reason: "It does." },
    }),
    found("later", { ...told, answer: { kind: "later", at, item: "pli_1" } }),
    found("again", {
      ...told,
      tellAgain: "upheld",
      upheld: { kind: "not_a_break", at, words: "neighbours do", reason: "No exception." },
    }),
    found("new"),
  ],
  updatedAt: at,
};
const since = new Date("2026-12-24T10:00:00.000Z");

describe("the report of breaks in committed text (ADR-0968)", () => {
  it("counts what became of each break, and what was not read or decided, apart", () => {
    const empty = { ...record, commits: [], breaks: [] };
    const unlisted = { ...empty, unlistedSince: at, postponedUnreadSince: at };
    const dropped = { commits: 2, breaks: 6, untold: 5, open: 1, newestAt: at };
    const old = { ...empty, dropped: { ...dropped, newestAt: before } };
    const summary = writtenBreakSummary(
      { records: [{ ...record, dropped }, unlisted, old], unreadable: 1 },
      since,
      { commits: 4, checkouts: 2, unread: 1 },
    );
    expect(summary).toMatchObject({
      checkouts: 3,
      dropped: { commits: 2, breaks: 6, untold: 5, open: 1 },
      upheld: 1,
      unlisted: 1,
      postponedUnread: 1,
      commits: { judged: 1, waiting: 1, unread: 1 },
      uncheckedFiles: 2,
      cleared: 3,
      undecided: 1,
      states: {
        undelivered: 1,
        corrected_in_turn: 1,
        unanswered: 1,
        cleared: 1,
        postponed: 1,
        reopened: 1,
        delivered: 0,
      },
      leftOut: 1,
      leftOutStates: { unanswered: 1, corrected_in_turn: 0, delivered: 0 },
    });
    expect(summary.breaks.filter(({ leftOut }) => leftOut).map(({ quote }) => quote)).toEqual([
      "left",
    ]);
    expect(summary.breaks.map(({ quote }) => quote)).toEqual([
      "fixed",
      "left",
      "kept",
      "later",
      "again",
      "new",
    ]);
    const lines = formatWrittenBreakSummary(summary);
    expect(lines[0]).toContain("6 in 1 judged commits of 3 checkouts");
    expect(lines[0]).toContain(
      "0 told, its turn has not ended; 1 corrected in the turn it was told; 0 corrected later; 0 told, and the turn's end could not read the line in the checkout or on its branch; 1 told, still standing, and nothing said of it (1 of them told only as a number)",
    );
    for (const said of [
      "1 commits not judged yet, 1 commits not read, 2 files not read whole, 1 places not decided",
      "In 1 checkouts Git could not list the new commits; how many were not judged is unknown.",
      "In 1 checkouts Lervo could not read the work records that hold postponed breaks; whether those are still open is unknown.",
      "Not looked at by any check: 4 commits made in 2 checkouts, whoever made them. 1 checkouts could not be read",
      "full records dropped 6 breaks, 5 of them never told and 1 told and still open, and 2 judged commits",
      "1 checkout records could not be read; what they hold is unknown",
      'rule_values a.ts (c1): "left" (told, still standing, and nothing said of it; told only as a number)',
      '"kept" (reviewed: breaks nothing) · answer not_a_break: E3 allows it · review: It does.',
      '"later" (left for later under an open work record) · answer later: pli_1',
      '"again" (to be told once more) · answer not_a_break: neighbours do · review: No exception.',
      "Answers a review found wrong: 1 breaks.",
      "because the denied call's answer had no room to name them: 1 breaks.",
    ])
      expect(lines.filter((line) => line.includes(said))).toHaveLength(1);
  });

  it("still says of a corrected break that it was told only as a number (ADR-1041)", () => {
    const gone = { ...told, goneAt: told.turnEndedAt };
    const breaks = [found("shown", gone), found("counted", { ...gone, leftOut: true })];
    const summary = writtenBreakSummary(
      { records: [{ ...record, breaks }], unreadable: 0 },
      new Date(before),
      null,
    );
    const lines = formatWrittenBreakSummary(summary).join("\n");
    expect(lines).toContain(
      "2 corrected in the turn it was told (1 of them told only as a number);",
    );
    expect(lines).toContain("written_checkouts_unlisted: Git could not list");
    expect(lines).toContain('"shown" (corrected in the turn it was told)');
    expect(lines).toContain('"counted" (corrected in the turn it was told; told only as a number)');
  });

  it("says the records are per checkout when asked for one agent", () => {
    expect(formatWrittenBreakSummary(null)).toEqual([
      "Breaks in committed text are kept per checkout, not per agent; run without --agent to see them.",
    ]);
  });
});
