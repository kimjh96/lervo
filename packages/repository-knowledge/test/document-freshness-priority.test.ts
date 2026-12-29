import { describe, expect, it } from "vitest";

import {
  admitDocumentFreshnessFindings,
  orderDocumentFreshnessFindings,
  type DocumentFreshnessTurns,
  type PrioritizedDocumentFreshnessFinding,
} from "../src/document-freshness-priority.js";

const DAY = "2026-12-28";
const YESTERDAY = "2026-12-27T09:00:00.000Z";

function entry(
  documentPath: string,
  priorityClass: PrioritizedDocumentFreshnessFinding["priorityClass"] = "other",
): PrioritizedDocumentFreshnessFinding {
  return {
    finding: {
      findingDigest: `digest of ${documentPath}`,
      documentPath,
      detectedAt: YESTERDAY,
      connectedPathChanges: [],
    },
    priorityClass,
  } as unknown as PrioritizedDocumentFreshnessFinding;
}

const order = (
  entries: PrioritizedDocumentFreshnessFinding[],
  turns: Partial<DocumentFreshnessTurns>,
) =>
  orderDocumentFreshnessFindings(entries, {
    lastTurn: {},
    continuing: new Set(),
    day: DAY,
    ...turns,
  }).map((item) => item.finding.documentPath);

describe("the turns of suspect documents (ADR-1070)", () => {
  it("puts a document without a turn before a safety document that had one", () => {
    const entries = [entry("served.md", "safety"), entry("waiting.md")];
    expect(order(entries, {})).toEqual(["served.md", "waiting.md"]);
    expect(order(entries, { lastTurn: { "served.md": YESTERDAY } })).toEqual([
      "waiting.md",
      "served.md",
    ]);
  });

  it("serves the oldest turn first once every document had one", () => {
    const lastTurn = {
      "a.md": "2026-12-28T03:00:00.000Z",
      "b.md": "2026-12-28T01:00:00.000Z",
      "c.md": "2026-12-28T02:00:00.000Z",
    };
    expect(order([entry("a.md", "safety"), entry("b.md"), entry("c.md")], { lastTurn })).toEqual([
      "b.md",
      "c.md",
      "a.md",
    ]);
  });

  it("finishes begun work first, but only once a day", () => {
    const entries = [entry("waiting.md", "safety"), entry("begun.md")];
    const continuing = new Set(["digest of begun.md"]);
    expect(order(entries, { continuing, lastTurn: { "begun.md": YESTERDAY } })).toEqual([
      "begun.md",
      "waiting.md",
    ]);
    expect(order(entries, { continuing })).toEqual(["begun.md", "waiting.md"]);
    expect(
      order(entries, { continuing, lastTurn: { "begun.md": `${DAY}T00:00:00.000Z` } }),
    ).toEqual(["waiting.md", "begun.md"]);
  });

  it("names the findings only the cycle's count left out, and none the budget did", () => {
    const admit = (tokensUsedToday: number) =>
      admitDocumentFreshnessFindings({
        ordered: ["a.md", "b.md", "c.md"].map((path) => entry(path)),
        candidates: [],
        holds: [],
        tokensUsedToday,
        policy: {
          maximumCandidatesPerCycle: 1,
          maximumTokensPerCandidate: 30_000,
          maximumTokensPerDay: 150_000,
        },
        now: new Date(`${DAY}T00:00:00.000Z`),
      });
    expect(admit(0).standby.map((item) => item.finding.documentPath)).toEqual(["b.md", "c.md"]);
    expect(admit(120_000)).toMatchObject({ standby: [], skippedForBudget: 2 });
  });
});
