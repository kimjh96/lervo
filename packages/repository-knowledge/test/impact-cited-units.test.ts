import { beforeEach, expect, it, vi } from "vitest";

import type { RepositoryKnowledgeScan } from "../src/types.js";

const stored = vi.hoisted(() => ({ claims: [] as unknown[] }));
vi.mock("../src/store-reader.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/store-reader.js")>()),
  loadStoredClaims: async () => stored.claims,
  loadStoredRelations: async () => [],
}));

const { analyzeRepositoryKnowledgeImpact } = await import("../src/impact.js");

beforeEach(() => {
  stored.claims = [];
});

/** A complete scan that counts how often its units are read. */
function countedScan(units: Array<{ unitId: string; unitVersionId: string }>) {
  const reads = { units: 0 };
  const scan = {
    sources: [],
    coverage: "complete",
    skippedForBudget: { sources: 0, bytes: 0 },
    projectId: "prj_impact",
    snapshotId: "snap_impact",
    get units() {
      reads.units += 1;
      return units;
    },
  } as unknown as RepositoryKnowledgeScan;
  return { scan, reads };
}

it("reads no scan unit when no claim or relation cites one", async () => {
  const { scan, reads } = countedScan([{ unitId: "unit_a", unitVersionId: "uver_a" }]);

  const report = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: "/work/repo", scan });

  expect(report).toMatchObject({ status: "current", items: [], lineageComplete: true });
  expect(reads.units).toBe(0);
});

it("judges each cited unit against the scan it reads once", async () => {
  stored.claims = [
    {
      file: "claim.yaml",
      value: {
        claimId: "claim_one",
        conceptId: "concept_one",
        // Still current; changed since (unit_b is now uver_b2); gone (no unit_c).
        evidenceUnitVersionIds: ["uver_a", "uver_b1", "uver_c1"],
        evidenceUnitIds: ["unit_a", "unit_b", "unit_c"],
      },
    },
  ];
  const { scan, reads } = countedScan([
    { unitId: "unit_a", unitVersionId: "uver_a" },
    { unitId: "unit_b", unitVersionId: "uver_b2" },
    { unitId: "unit_unrelated", unitVersionId: "uver_unrelated" },
  ]);

  const report = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: "/work/repo", scan });

  expect(report.items.find((item) => item.subjectId === "claim_one")).toEqual({
    subjectKind: "claim",
    subjectId: "claim_one",
    freshness: "stale",
    evidence: { current: 1, stale: 2, unknown: 0 },
    reasons: ["source_unit_changed", "source_unit_missing"],
  });
  expect(reads.units).toBe(1);
});

// A claim may cite versions with fewer unit ids, or none: a version the scan still holds counts
// as current on its own, whether or not a unit id was cited beside it.
it.each([
  {
    case: "no unit ids",
    evidenceUnitIds: undefined,
    evidence: { current: 1, stale: 0, unknown: 1 },
    freshness: "unknown",
    reasons: ["lineage_unavailable"],
  },
  {
    case: "fewer unit ids than versions",
    evidenceUnitIds: ["unit_gone"],
    evidence: { current: 1, stale: 1, unknown: 0 },
    freshness: "stale",
    reasons: ["source_unit_missing"],
  },
])("counts a cited current version with $case as current", async (row) => {
  stored.claims = [
    {
      file: "claim.yaml",
      value: {
        claimId: "claim_versions",
        conceptId: "concept_one",
        evidenceUnitVersionIds: ["uver_gone", "uver_a"],
        ...(row.evidenceUnitIds === undefined ? {} : { evidenceUnitIds: row.evidenceUnitIds }),
      },
    },
  ];
  const { scan } = countedScan([{ unitId: "unit_a", unitVersionId: "uver_a" }]);

  const report = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: "/work/repo", scan });

  expect(report.items.find((item) => item.subjectId === "claim_versions")).toEqual({
    subjectKind: "claim",
    subjectId: "claim_versions",
    freshness: row.freshness,
    evidence: row.evidence,
    reasons: row.reasons,
  });
});

// ADR-0840: the evidence window is read apart from the scan, so a citation the scan does not hold
// is asked of it, and only then.
it("asks the evidence only for what the scan does not hold and judges what it holds", async () => {
  stored.claims = [
    {
      file: "claim.yaml",
      value: {
        claimId: "claim_evidence",
        conceptId: "concept_one",
        // In the scan; in the evidence; changed in the evidence; in neither.
        evidenceUnitVersionIds: ["uver_a", "uver_event", "uver_check1", "uver_gone"],
        evidenceUnitIds: ["unit_a", "unit_event", "unit_check", "unit_gone"],
      },
    },
  ];
  const { scan } = countedScan([{ unitId: "unit_a", unitVersionId: "uver_a" }]);
  const held = vi.fn((asked: { versionIds: Set<string>; unitIds: Set<string> }) => ({
    versionIds: new Set([...asked.versionIds].filter((id) => id === "uver_event")),
    unitIds: new Set([...asked.unitIds].filter((id) => id === "unit_event" || id === "unit_check")),
  }));

  const report = await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: "/work/repo",
    scan,
    evidence: { held },
  });

  expect(held).toHaveBeenCalledTimes(1);
  expect(held.mock.calls[0]![0]).toEqual({
    versionIds: new Set(["uver_event", "uver_check1", "uver_gone"]),
    unitIds: new Set(["unit_event", "unit_check", "unit_gone"]),
  });
  expect(report.items.find((item) => item.subjectId === "claim_evidence")).toEqual({
    subjectKind: "claim",
    subjectId: "claim_evidence",
    freshness: "stale",
    evidence: { current: 2, stale: 2, unknown: 0 },
    reasons: ["source_unit_changed", "source_unit_missing"],
  });
});

it("asks the evidence nothing when the scan holds every citation or nothing is cited", async () => {
  const held = vi.fn();
  const { scan } = countedScan([{ unitId: "unit_a", unitVersionId: "uver_a" }]);
  await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: "/work/repo",
    scan,
    evidence: { held },
  });
  stored.claims = [
    {
      file: "claim.yaml",
      value: {
        claimId: "claim_scan",
        conceptId: "concept_one",
        evidenceUnitVersionIds: ["uver_a"],
        evidenceUnitIds: ["unit_a"],
      },
    },
  ];
  const report = await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: "/work/repo",
    scan,
    evidence: { held },
  });

  expect(held).not.toHaveBeenCalled();
  expect(report.status).toBe("current");
});
