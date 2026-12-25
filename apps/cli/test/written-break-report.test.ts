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
    found("left", told),
    found("new"),
  ],
  updatedAt: at,
};
const since = new Date("2026-12-24T10:00:00.000Z");

describe("the report of breaks in committed text (ADR-0968)", () => {
  it("counts what became of each break, and what was not read or decided, apart", () => {
    const empty = { ...record, commits: [], breaks: [] };
    const unlisted = { ...empty, unlistedSince: at };
    const dropped = { commits: 2, breaks: 6, untold: 5, newestAt: at };
    const old = { ...empty, dropped: { ...dropped, newestAt: before } };
    const summary = writtenBreakSummary(
      { records: [{ ...record, dropped }, unlisted, old], unreadable: 1 },
      since,
    );
    expect(summary).toMatchObject({
      checkouts: 3,
      dropped: { commits: 2, breaks: 6, untold: 5 },
      unlisted: 1,
      commits: { judged: 1, waiting: 1, unread: 1 },
      uncheckedFiles: 2,
      cleared: 3,
      undecided: 1,
      states: { undelivered: 1, corrected_in_turn: 1, left: 1, delivered: 0 },
    });
    expect(summary.breaks.map(({ quote }) => quote)).toEqual(["fixed", "left", "new"]);
    const lines = formatWrittenBreakSummary(summary);
    expect(lines[0]).toContain("3 in 1 judged commits of 3 checkouts");
    expect(lines[0]).toContain(
      "1 corrected in the turn it was told; 0 corrected later; 1 told and left as written",
    );
    for (const said of [
      "1 commits not judged yet, 1 commits not read, 2 files not read whole, 1 places not decided",
      "In 1 checkouts Git could not list the new commits; how many were not judged is unknown.",
      "full records dropped 6 breaks, 5 of them never told, and 2 judged commits",
      "1 checkout records could not be read; what they hold is unknown",
      'rule_values a.ts (c1): "left" (told and left as written)',
    ])
      expect(lines.filter((line) => line.includes(said))).toHaveLength(1);
  });

  it("says the records are per checkout when asked for one agent", () => {
    expect(formatWrittenBreakSummary(null)).toEqual([
      "Breaks in committed text are kept per checkout, not per agent; run without --agent to see them.",
    ]);
  });
});
