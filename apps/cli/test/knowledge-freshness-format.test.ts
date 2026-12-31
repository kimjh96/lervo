import { describe, expect, it } from "vitest";

import type { DocumentFreshnessStatusReport } from "@lervo/repository-knowledge-runtime";

import { formatDocumentFreshnessStatus } from "../src/knowledge-freshness-format.js";

const status = (suspicionQueue: DocumentFreshnessStatusReport["suspicionQueue"]) =>
  ({
    schemaVersion: 1,
    kind: "document_freshness.status",
    enabled: true,
    ...(suspicionQueue === undefined ? {} : { suspicionQueue }),
    counts: { byState: {}, byPriority: {} },
    oldestOpen: null,
    budget: {
      day: "2026-12-05",
      tokensUsed: 0,
      maximumTokensPerDay: 150_000,
      attempts: 0,
      verified: 0,
    },
    holds: [],
    recentApplies: [],
    summary: { staleCount: 0, awaitingReviewCount: 0 },
  }) as unknown as DocumentFreshnessStatusReport;

describe("the document check's turn in freshness status", () => {
  const line = (check: DocumentFreshnessStatusReport["check"]) =>
    formatDocumentFreshnessStatus({ ...status(undefined), ...(check && { check }) })
      .split("\n")
      .find((text) => text.startsWith("document check:"));
  const lastRanAt = "2026-12-29T05:51:38.201Z";
  const waitingSince = "2026-12-29T07:14:00.000Z";

  it.each([
    [{ lastRanAt, waitingSince: null }, `last ran ${lastRanAt}`],
    [
      { lastRanAt, waitingSince },
      `last ran ${lastRanAt} · waiting for its turn since ${waitingSince}`,
    ],
    [
      { lastRanAt: null, waitingSince },
      `no run is recorded yet · waiting for its turn since ${waitingSince}`,
    ],
  ])("says when it last ran and since when it waits: %o", (check, said) => {
    expect(line({ status: "read", ...check })).toBe(`document check: ${said}`);
  });

  it("says unknown when no turn is recorded or the record does not read", () => {
    expect(line({ status: "not_recorded" })).toContain("unknown");
    expect(line({ status: "unreadable" })).toMatch(
      /^document check: maintenance_schedule_unreadable · .*unknown/u,
    );
    expect(line(undefined)).toBeUndefined();
  });
});

describe("ADR-0716 suspicion queue in freshness status", () => {
  it("says what the queue dropped, could not check, and how the resident check went", () => {
    const text = formatDocumentFreshnessStatus(
      status({
        resident: { status: "unchecked", reasonCode: "relation_web_stale", failedStep: "policy" },
        droppedSetCount: 88,
        droppedOpenSuspicionCount: 4,
        uncheckedCount: 2,
        lastUncheckedAt: "2026-12-05T01:00:00.000Z",
        residentUncheckedCount: 1,
        droppedUncheckedCount: 3,
        droppedResidentUncheckedCount: 1,
      }),
    );
    expect(text).toContain(
      "suspicion queue: resident unchecked (relation_web_stale at policy) · unchecked changes 2 · unchecked changes dropped 3 (1 of them ranges of the resident) · sets dropped 88 (4 open suspicions lost with them)",
    );
  });

  it("says unknown, never 0, for what the store of unchecked changes did not tell", () => {
    const queue = {
      resident: { status: "checked" as const, suspicionSetIds: [] },
      droppedSetCount: 0,
      droppedOpenSuspicionCount: 0,
      uncheckedCount: 0,
      lastUncheckedAt: null,
      residentUncheckedCount: 0,
      droppedUncheckedCount: 22,
      droppedResidentUncheckedCount: null,
    };
    expect(formatDocumentFreshnessStatus(status(queue))).toContain(
      "unchecked changes 0 · unchecked changes dropped 22 (unknown of them ranges of the resident)",
    );
    // A cycle an older version recorded never looked for the agents' answers.
    expect(formatDocumentFreshnessStatus(status(queue))).not.toContain("agents' answers");
    // A failure has its code and what it means; what was read has nothing to explain.
    expect(formatDocumentFreshnessStatus(status({ ...queue, answers: "read" }))).toMatch(
      /agents' answers read$/mu,
    );
    for (const answers of [
      "agent_store_unreadable",
      "own_answers_unreadable",
      "undecided",
      "not_kept",
    ] as const)
      expect(formatDocumentFreshnessStatus(status({ ...queue, answers }))).toMatch(
        new RegExp(`agents' answers ${answers} \\(Lervo could not .+; the next cycle .+\\)$`, "mu"),
      );
    const unread = {
      ...queue,
      uncheckedCount: null,
      residentUncheckedCount: null,
      droppedUncheckedCount: null,
      droppedSetCount: null,
      droppedOpenSuspicionCount: null,
    };
    expect(formatDocumentFreshnessStatus(status(unread))).toContain(
      "unchecked changes unknown · unchecked changes dropped unknown · sets dropped unknown",
    );
    // A cycle an older version recorded has the sets without their open suspicions.
    const { droppedOpenSuspicionCount: _absent, ...older } = { ...queue, droppedSetCount: 3885 };
    expect(formatDocumentFreshnessStatus(status(older as unknown as typeof queue))).toContain(
      "sets dropped 3885 (unknown open suspicions lost with them)",
    );
  });

  it("says when the last cycle did not observe the queue, and nothing before any cycle", () => {
    expect(formatDocumentFreshnessStatus(status(null))).toContain(
      "suspicion queue: not observed in the last cycle",
    );
    expect(formatDocumentFreshnessStatus(status(undefined))).not.toContain("suspicion queue");
  });

  it("says no debt was observed before any cycle, never debt 0 (pli_7b7f1e99)", () => {
    const report = { ...status(undefined), lastCycleAt: null, debt: [] };
    expect(formatDocumentFreshnessStatus(report)).toContain(
      "Lervo debt not observed: no cycle ran here",
    );
    expect(
      formatDocumentFreshnessStatus({ ...report, lastCycleAt: "2026-12-08T00:00:00.000Z" }),
    ).toContain("Lervo debt 0 (no owner action)");
  });

  it("lists the summary set with each document's margin", () => {
    const report = {
      ...status(undefined),
      summarySet: {
        minimumAreas: 4,
        documents: [
          { documentPath: "AGENTS.md", areas: 9, margin: 5 },
          { documentPath: "docs/product/vision.md", areas: 4, margin: 0 },
        ],
      },
    } as DocumentFreshnessStatusReport;
    expect(formatDocumentFreshnessStatus(report)).toContain(
      "summary set (4 areas): AGENTS.md 9 areas (+5), docs/product/vision.md 4 areas (+0)",
    );
  });
});

describe("ADR-1066 removed code names in freshness status", () => {
  const text = (codeNames: DocumentFreshnessStatusReport["codeNames"]) =>
    formatDocumentFreshnessStatus({ ...status(undefined), codeNames });

  it("counts what the check has not decided", () => {
    expect(text({ status: "read", waitingDocuments: 3, undatedNames: 2 })).toContain(
      "removed code names and paths: documents not dated yet 3 · names without a dated line 2",
    );
  });

  it("says a check that was not made is unknown, with its code first and what comes next", () => {
    expect(text(null)).toContain("removed code names and paths: not observed in the last cycle");
    const unavailable = text({
      ...{ status: "unavailable", reasonCode: "freshness_code_names_unreadable" },
      detail: "missing object",
    });
    expect(unavailable).toContain(
      "removed code names and paths: freshness_code_names_unreadable · Lervo could not check which documents name removed code or paths, so their number is unknown (missing object) · it checks again after the next change or the next day",
    );
  });

  it("says nothing for a cycle an older version recorded", () => {
    expect(formatDocumentFreshnessStatus(status(undefined))).not.toContain("removed code names");
  });
});

describe("ADR-1152 absent paths and history in freshness status", () => {
  const line = (pathHistory: DocumentFreshnessStatusReport["pathHistory"]) =>
    formatDocumentFreshnessStatus({ ...status(undefined), pathHistory })
      .split("\n")
      .find((text) => text.startsWith("absent paths"));

  it.each([
    [null, "not observed in the last cycle"],
    [{ status: "read", waitingDocuments: 0 }, "compared with the whole history"],
    [
      { status: "reading", waitingDocuments: 1 },
      "the history is not read to its end yet, and the next check reads on · 1 document waits and is not judged",
    ],
    [
      { status: "shallow", waitingDocuments: 0 },
      "this clone holds only part of the history, so each of them counts as removed",
    ],
    [
      {
        status: "unavailable",
        reasonCode: "freshness_path_history_unreadable",
        detail: "git_timed_out",
        waitingDocuments: 3,
      },
      "freshness_path_history_unreadable · Lervo could not read the history (git_timed_out), so it does not know which of them were ever there, and the next check asks again · 3 documents wait and are not judged",
    ],
  ] as const)("says how far history was read (%o)", (history, text) => {
    expect(line(history)).toBe(`absent paths that documents name: ${text}`);
  });

  it("says nothing for a cycle an older version recorded", () => {
    expect(line(undefined)).toBeUndefined();
  });
});

describe("ADR-1070 evidence gaps in freshness status", () => {
  const recovering = (gapCounts: Record<string, number>) =>
    formatDocumentFreshnessStatus({
      ...status(undefined),
      technicalRecovery: {
        pending: 1,
        exhausted: 2,
        reasonCounts: { freshness_evidence_unavailable: 3 },
        gapCounts,
      },
    });

  it("counts what kept the evidence from being whole", () => {
    expect(recovering({ changed_path_not_readable: 2, too_many_dependency_paths: 1 })).toContain(
      "evidence gaps: changed_path_not_readable 2, too_many_dependency_paths 1",
    );
  });

  it("says how many questions are asked in part, and only when there are some (ADR-1125)", () => {
    const asked = (narrowed: number) => {
      const recovery = { pending: 0, exhausted: 0, reasonCounts: {}, gapCounts: {}, narrowed };
      return formatDocumentFreshnessStatus({ ...status(undefined), technicalRecovery: recovery });
    };
    expect(asked(1)).toContain("asked in part: 1 question · Lervo could not gather the evidence");
    expect(asked(0)).not.toContain("asked in part");
  });

  it("has no such line when no gap was recorded", () => {
    expect(recovering({})).not.toContain("evidence gaps");
  });
});

describe("ADR-1070 documents that are not judged for their names", () => {
  const text = (paths: string[]) =>
    formatDocumentFreshnessStatus({
      ...status(undefined),
      unjudgedNames: { status: "read", paths },
    });
  const paths = Array.from({ length: 10 }, (_, at) => `docs/token-${at}.md`);

  it("names them, says why, and says what makes them judged", () => {
    expect(text(["docs/token-usage.md"])).toMatch(
      /^documents not judged for their names: 1 · docs\/token-usage\.md · the name or folder of each .* rename or move a document that is none of these, and check one whose name must stay yourself$/mu,
    );
  });

  it("counts all of them and says where the rest are named", () => {
    expect(text(paths)).toContain(
      "names: 10 · docs/token-0.md, docs/token-1.md, docs/token-2.md, docs/token-3.md, docs/token-4.md, docs/token-5.md, docs/token-6.md, docs/token-7.md, and 2 more (--json names them) ·",
    );
    expect(text(paths.slice(0, 9))).toContain("docs/token-7.md, and 1 more (--json names them) ·");
    expect(text(paths.slice(0, 8))).not.toContain("more (--json");
  });

  it("tells an unknown list from an empty one", () => {
    const unknown = formatDocumentFreshnessStatus({
      ...status(undefined),
      unjudgedNames: {
        status: "unavailable",
        reasonCode: "freshness_unjudged_names_unreadable",
        detail: "not a git repository",
      },
    });
    expect(unknown).toMatch(
      /^documents not judged for their names: freshness_unjudged_names_unreadable · .* unknown \(not a git repository\) · fix what Git reports, then run lervo knowledge freshness status again$/mu,
    );
    expect(text([])).not.toContain("documents not judged for their names");
  });
});

describe("cut-off background writes in freshness status", () => {
  const line = (viewRecoveries: DocumentFreshnessStatusReport["viewRecoveries"]) =>
    formatDocumentFreshnessStatus({
      ...status(undefined),
      ...(viewRecoveries && { viewRecoveries }),
    })
      .split("\n")
      .find((text) => text.includes("store view"));

  it("counts what was settled and what was reset, and stays quiet when none stopped", () => {
    const said = line({
      status: "read",
      recoveries: {
        schemaVersion: 1,
        settled: 2,
        reset: 1,
        last: {
          at: "2026-12-30T14:00:00.000Z",
          outcome: "reset",
          reason: "knowledge_recovery_invalid",
        },
      },
    });
    expect(said).toContain("2");
    expect(said).toContain("knowledge_recovery_invalid");
    expect(line({ status: "none" })).toBeUndefined();
    expect(line(undefined)).toBeUndefined();
  });

  it("says unknown, code first, when the count does not read", () => {
    expect(
      line({
        status: "unreadable",
        code: "knowledge_store_view_recoveries_unreadable",
        path: "/repo/recoveries.json",
      }),
    ).toMatch(
      /^knowledge_store_view_recoveries_unreadable: Lervo could not .*unknown.*\/repo\/recoveries\.json/u,
    );
  });
});

describe("where the fixes of the view stand in freshness status", () => {
  type Report = DocumentFreshnessStatusReport;
  const lines = (fixes: Report["fixes"], proposalReview?: Report["proposalReview"]) =>
    formatDocumentFreshnessStatus({
      ...status(undefined),
      ...(fixes && { fixes }),
      ...(proposalReview && { proposalReview }),
    }).split("\n");
  const starting = (text: string[], start: string) => text.find((line) => line.startsWith(start));
  const fixes = {
    status: "read",
    inView: 21,
    onBaseBranch: 1,
    waiting: 2,
    overtaken: 3,
    declined: 4,
    ended: 5,
    unknown: 6,
  } as const;

  it("says the view, the base branch, and the wait apart", () => {
    expect(starting(lines(fixes), "fixes")).toBe(
      "fixes applied in Lervo's view: 21 · on the base branch 1 · waiting for a commit 2 · overtaken by a newer commit 3 · declined 4 · ended without a commit 5 · unknown 6",
    );
    expect(lines(fixes)[0]).toBe(
      "Document freshness: enabled · stale in Lervo's view 0 · held by Lervo 0 · Lervo debt 0 (no owner action)",
    );
    expect(starting(lines(undefined), "fixes")).toBeUndefined();
  });

  it("says unknown with the code when the proposals did not read", () => {
    const said = starting(lines({ status: "unread", inView: 21, code: "EACCES" }), "fixes")!;
    expect(said).toContain("21 · EACCES");
    expect(said).toContain("unknown");
    expect(said).not.toContain("on the base branch");
  });

  it("says how the last review of overtaken proposals went", () => {
    const review = {
      schemaVersion: 1,
      at: "2026-12-31T09:00:00.000Z",
      ended: 3,
      carried: 1,
      failed: 0,
      failureCode: null,
    } as const;
    const said = (read: Report["proposalReview"]) => starting(lines(fixes, read), "overtaken");
    expect(said({ status: "read", review })).toBe(
      "overtaken proposals: last review 2026-12-31T09:00:00.000Z · 3 ended · 1 carried to the newer text",
    );
    expect(
      said({ status: "read", review: { ...review, failed: 2, failureCode: "EACCES" } }),
    ).toContain("2 could not be judged (EACCES)");
    expect(said({ status: "unreadable", code: "knowledge_proposal_review_unreadable" })).toContain(
      "unknown",
    );
    expect(said({ status: "none" })).toBeUndefined();
  });

  it("says a debt nobody observed and a hold", () => {
    const [first] = formatDocumentFreshnessStatus({
      ...status(undefined),
      lastCycleAt: null,
      zeroSuccessHold: { until: "2026-12-31T09:00:00.000Z" },
    } as Report).split("\n");
    expect(first).toContain("Lervo debt not observed: no cycle ran here");
    expect(first).toContain("generation on hold until 2026-12-31T09:00:00.000Z");
  });
});
