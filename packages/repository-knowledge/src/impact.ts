import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { allInOrder } from "./all-in-order.js";
import { stableId } from "./integrity.js";
import {
  loadStoredClaims,
  loadStoredRelations,
  type StoredClaim,
  type StoredRelation,
} from "./store-reader.js";
import type {
  KnowledgeFreshness,
  KnowledgeImpactItem,
  KnowledgeImpactReason,
  KnowledgeImpactReport,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";
import { observedOnlySource } from "./scan-retention.js";

/** What impact analysis reads of a scan; its units are read once, and only when one is cited. */
export interface ImpactScan extends Pick<
  RepositoryKnowledgeScan,
  "projectId" | "snapshotId" | "coverage" | "skippedForBudget" | "sources"
> {
  units: Iterable<Pick<RepositorySourceUnitIdentity, "unitId" | "unitVersionId">>;
}

interface EvidenceSubject {
  subjectKind: "claim" | "relation";
  subjectId: string;
  conceptIds: string[];
  evidenceUnitVersionIds: string[];
  evidenceUnitIds?: string[];
}

function aggregateFreshness(counts: KnowledgeImpactItem["evidence"]): KnowledgeFreshness {
  if (counts.stale > 0) return "stale";
  if (counts.unknown > 0) return "unknown";
  return "current";
}

function evaluateSubject(input: {
  /** Every unit of every source is present, so an absent unit is provably missing. */
  complete: boolean;
  subject: EvidenceSubject;
  current: CitedUnits;
}): KnowledgeImpactItem {
  const evidence = { current: 0, stale: 0, unknown: 0 };
  const reasons = new Set<KnowledgeImpactReason>();
  input.subject.evidenceUnitVersionIds.forEach((versionId, index) => {
    if (input.current.versionIds.has(versionId)) {
      evidence.current += 1;
      return;
    }
    // A version the scan does not hold names no current unit, so only the cited unit id can.
    const unitId = input.subject.evidenceUnitIds?.[index];
    if (unitId === undefined) {
      evidence.unknown += 1;
      reasons.add("lineage_unavailable");
      if (!input.complete) reasons.add("scan_incomplete");
    } else if (input.current.unitIds.has(unitId)) {
      evidence.stale += 1;
      reasons.add("source_unit_changed");
    } else if (!input.complete) {
      evidence.unknown += 1;
      reasons.add("scan_incomplete");
    } else {
      evidence.stale += 1;
      reasons.add("source_unit_missing");
    }
  });
  return {
    subjectKind: input.subject.subjectKind,
    subjectId: input.subject.subjectId,
    freshness: aggregateFreshness(evidence),
    evidence,
    reasons: [...reasons].sort(),
  };
}

/** The cited unit versions and units the scan still holds. */
export interface CitedUnits {
  versionIds: Set<string>;
  unitIds: Set<string>;
}

/** Units cited from outside the repository, such as verification and execution evidence. */
export interface EvidenceOutsideScan {
  /** Of what is asked, the unit versions and units it holds. */
  held(asked: CitedUnits): CitedUnits;
}

/**
 * Looks up only what the subjects cite. Every query runs this over the whole scan, which holds
 * every unit of the repository (172,600 in this one), so an index of all units would cost the
 * repository's size on each query; with no subject it reads no unit at all (rule_e340).
 */
function citedUnitsInScan(subjects: readonly EvidenceSubject[], scan: ImpactScan): CitedUnits {
  const current: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
  const citedVersionIds = new Set(subjects.flatMap((subject) => subject.evidenceUnitVersionIds));
  const citedUnitIds = new Set(subjects.flatMap((subject) => subject.evidenceUnitIds ?? []));
  if (citedVersionIds.size === 0 && citedUnitIds.size === 0) return current;
  for (const unit of scan.units) {
    if (citedVersionIds.has(unit.unitVersionId)) current.versionIds.add(unit.unitVersionId);
    if (citedUnitIds.has(unit.unitId)) current.unitIds.add(unit.unitId);
  }
  return current;
}

function subjectForClaim(claim: StoredClaim): EvidenceSubject {
  return {
    subjectKind: "claim",
    subjectId: claim.claimId,
    conceptIds: [claim.conceptId],
    evidenceUnitVersionIds: claim.evidenceUnitVersionIds,
    ...(claim.evidenceUnitIds === undefined ? {} : { evidenceUnitIds: claim.evidenceUnitIds }),
  };
}

function subjectForRelation(relation: StoredRelation): EvidenceSubject {
  return {
    subjectKind: "relation",
    subjectId: relation.relationId,
    conceptIds: [relation.from.id, relation.to.id],
    evidenceUnitVersionIds: relation.evidenceUnitVersionIds,
    ...(relation.evidenceUnitIds === undefined
      ? {}
      : { evidenceUnitIds: relation.evidenceUnitIds }),
  };
}

/**
 * The cited versions and units the scan does not hold, asked of the evidence only when there are
 * any, so a repository whose claims cite no evidence never makes an evidence unit (ADR-0840).
 */
function citedUnitsWithEvidence(
  subjects: readonly EvidenceSubject[],
  scan: ImpactScan,
  evidence: EvidenceOutsideScan | undefined,
): CitedUnits {
  const current = citedUnitsInScan(subjects, scan);
  if (evidence === undefined) return current;
  const asked: CitedUnits = {
    versionIds: new Set(
      subjects
        .flatMap((subject) => subject.evidenceUnitVersionIds)
        .filter((id) => !current.versionIds.has(id)),
    ),
    unitIds: new Set(
      subjects
        .flatMap((subject) => subject.evidenceUnitIds ?? [])
        .filter((id) => !current.unitIds.has(id)),
    ),
  };
  if (asked.versionIds.size === 0 && asked.unitIds.size === 0) return current;
  const held = evidence.held(asked);
  return {
    versionIds: new Set([...current.versionIds, ...held.versionIds]),
    unitIds: new Set([...current.unitIds, ...held.unitIds]),
  };
}

export async function analyzeRepositoryKnowledgeImpact(input: {
  repositoryRoot: string;
  scan: ImpactScan;
  /** Evidence a citation may name apart from the scan; without it the scan holds all evidence. */
  evidence?: EvidenceOutsideScan;
}): Promise<KnowledgeImpactReport> {
  const root = resolve(input.repositoryRoot);
  const [storedClaims, storedRelations] = await allInOrder([
    loadStoredClaims(root),
    loadStoredRelations(root),
  ]);
  const invalid = [...storedClaims, ...storedRelations].find((item) => item.value === null);
  if (invalid !== undefined) {
    throw new RepositoryKnowledgeError(
      "knowledge_impact_invalid",
      `Impact cannot be calculated for sidecar: ${invalid.file}`,
    );
  }

  const subjects: EvidenceSubject[] = [
    ...storedClaims.flatMap((item) => (item.value === null ? [] : [subjectForClaim(item.value)])),
    ...storedRelations.flatMap((item) =>
      item.value === null ? [] : [subjectForRelation(item.value)],
    ),
  ];
  // Historical source-unit snapshots are deliberately not retained. New semantic
  // records carry stable unit IDs; legacy version-only evidence becomes unknown
  // after state cleanup instead of making a rebuildable cache canonical.
  const current = citedUnitsWithEvidence(subjects, input.scan, input.evidence);

  // Unit ids are one-way digests, so an absent cited unit cannot be attributed to a source. Any
  // observed-only source (ADR-0544) may own it, so absence proves deletion only when every source
  // is retained; otherwise it is unknown with `scan_incomplete`, never stale.
  const unitsComplete =
    input.scan.coverage === "complete" && !input.scan.sources.some(observedOnlySource);
  const semanticItems = subjects.map((subject) => ({
    subject,
    item: evaluateSubject({
      complete: unitsComplete,
      subject,
      current,
    }),
  }));
  const conceptMembers = new Map<string, KnowledgeImpactItem[]>();
  for (const { subject, item } of semanticItems) {
    for (const conceptId of subject.conceptIds) {
      const members = conceptMembers.get(conceptId) ?? [];
      members.push(item);
      conceptMembers.set(conceptId, members);
    }
  }
  const conceptItems: KnowledgeImpactItem[] = [...conceptMembers.entries()].map(
    ([conceptId, members]) => {
      const evidence = members.reduce(
        (sum, item) => ({
          current: sum.current + item.evidence.current,
          stale: sum.stale + item.evidence.stale,
          unknown: sum.unknown + item.evidence.unknown,
        }),
        { current: 0, stale: 0, unknown: 0 },
      );
      return {
        subjectKind: "concept",
        subjectId: conceptId,
        freshness: aggregateFreshness(evidence),
        evidence,
        reasons: [...new Set(members.flatMap((item) => item.reasons))].sort(),
      };
    },
  );
  const items = [...semanticItems.map(({ item }) => item), ...conceptItems].sort(
    (left, right) =>
      inOneOrder(left.subjectKind, right.subjectKind) ||
      inOneOrder(left.subjectId, right.subjectId),
  );
  const summary = {
    current: items.filter((item) => item.freshness === "current").length,
    stale: items.filter((item) => item.freshness === "stale").length,
    unknown: items.filter((item) => item.freshness === "unknown").length,
    affectedConcepts: conceptItems.filter((item) => item.freshness === "stale").length,
  };
  const lineageComplete = !items.some((item) => item.reasons.includes("lineage_unavailable"));
  const materials = {
    coverage: input.scan.coverage,
    skippedForBudget: input.scan.skippedForBudget,
    projectId: input.scan.projectId,
    sourceSnapshotId: input.scan.snapshotId,
    status:
      summary.stale > 0
        ? ("affected" as const)
        : summary.unknown > 0 || input.scan.coverage !== "complete"
          ? ("unknown" as const)
          : ("current" as const),
    lineageComplete,
    summary,
    items,
  };
  return { schemaVersion: 1, reportId: stableId("kimpact", materials), ...materials };
}
