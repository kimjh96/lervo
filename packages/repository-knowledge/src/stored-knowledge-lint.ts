import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import { lintConceptPublication } from "./concept-publication-lint.js";
import { analyzeRepositoryKnowledgeImpact, type EvidenceOutsideScan } from "./impact.js";
import { heldScanUnits } from "./scan-unit-lookup.js";
import {
  loadStoredClaims,
  loadStoredConcepts,
  loadStoredRelations,
  type StoredClaim,
  type StoredConcept,
  type StoredRelation,
  type StoredValue,
} from "./store-reader.js";
import type {
  KnowledgeLintIssue,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** What the current scan says about the evidence of each claim and relation; empty when unread. */
type SubjectImpacts = ReadonlyMap<
  string,
  Awaited<ReturnType<typeof analyzeRepositoryKnowledgeImpact>>["items"][number]
>;

async function lintConcepts(input: {
  root: string;
  concepts: ReadonlyArray<StoredValue<StoredConcept>>;
  /** Of the unit versions the concepts name, those the scan holds. */
  currentUnitVersions: ReadonlySet<string>;
  materialized: boolean;
  issues: KnowledgeLintIssue[];
}): Promise<void> {
  const { root, concepts, currentUnitVersions, issues } = input;
  const claimedPaths = new Map<string, string>();
  for (const stored of concepts) {
    if (stored.value === null) {
      issues.push({
        code: "invalid_concept",
        severity: "error",
        path: stored.file,
        message: stored.error ?? "The concept sidecar is invalid.",
      });
      continue;
    }
    const concept = stored.value;
    if (concept.publicationStatus === "deprecated") continue;
    const existing = claimedPaths.get(concept.path);
    if (existing !== undefined) {
      issues.push({
        code: "publication_path_conflict",
        severity: "error",
        path: stored.file,
        message: `${concept.path} conflicts with ${existing}.`,
      });
    } else claimedPaths.set(concept.path, concept.conceptId);
    const publication = await lintConceptPublication({
      root,
      file: stored.file,
      concept,
      snapshot: { currentUnits: currentUnitVersions, materialized: input.materialized },
    });
    if (publication !== null) issues.push(publication);
    // Nothing else is judged for a path outside the repository.
    if (publication?.code === "publication_outside_repository") continue;
    const stale = concept.sourceUnitVersionIds.filter((id) => !currentUnitVersions.has(id));
    if (stale.length > 0) {
      issues.push({
        code: "source_unit_stale",
        severity: "warning",
        path: stored.file,
        message: `${stale.length} source unit versions differ from the current snapshot.`,
      });
    }
  }
}

function lintClaims(
  claims: ReadonlyArray<StoredValue<StoredClaim>>,
  conceptIds: ReadonlySet<string>,
  impactBySubject: SubjectImpacts,
  issues: KnowledgeLintIssue[],
): void {
  for (const stored of claims) {
    if (stored.value === null) {
      issues.push({
        code: "invalid_claim",
        severity: "error",
        path: stored.file,
        message: stored.error ?? "The claim sidecar is invalid.",
      });
      continue;
    }
    if (!conceptIds.has(stored.value.conceptId))
      issues.push({
        code: "claim_concept_missing",
        severity: "error",
        path: stored.file,
        message: "The claim references a concept that does not exist.",
      });
    const claimImpact = impactBySubject.get(`claim:${stored.value.claimId}`);
    if (claimImpact?.freshness === "stale")
      issues.push({
        code: "claim_evidence_stale",
        severity: "warning",
        path: stored.file,
        message: `Claim evidence depends on changed or deleted source units: ${claimImpact.reasons.join(", ")}`,
      });
    if (claimImpact?.freshness === "unknown")
      issues.push({
        code: "claim_evidence_unknown",
        severity: "warning",
        path: stored.file,
        message: "Stable source-unit lineage cannot be confirmed for the claim evidence.",
      });
  }
}

function lintRelations(
  relations: ReadonlyArray<StoredValue<StoredRelation>>,
  conceptIds: ReadonlySet<string>,
  impactBySubject: SubjectImpacts,
  issues: KnowledgeLintIssue[],
): void {
  for (const stored of relations) {
    if (stored.value === null) {
      issues.push({
        code: "invalid_relation",
        severity: "error",
        path: stored.file,
        message: stored.error ?? "The relation sidecar is invalid.",
      });
      continue;
    }
    if (!conceptIds.has(stored.value.from.id) || !conceptIds.has(stored.value.to.id))
      issues.push({
        code: "relation_endpoint_missing",
        severity: "error",
        path: stored.file,
        message: "A relation concept endpoint is missing.",
      });
    const relationImpact = impactBySubject.get(`relation:${stored.value.relationId}`);
    if (relationImpact?.freshness === "stale")
      issues.push({
        code: "relation_evidence_stale",
        severity: "warning",
        path: stored.file,
        message: `Relation evidence depends on changed or deleted source units: ${relationImpact.reasons.join(", ")}`,
      });
    if (relationImpact?.freshness === "unknown")
      issues.push({
        code: "relation_evidence_unknown",
        severity: "warning",
        path: stored.file,
        message: "Stable source-unit lineage cannot be confirmed for the relation evidence.",
      });
  }
}

/**
 * Judges the stored concepts, claims, and relations against the scan, and answers how many
 * concepts could be read.
 */
export async function lintStoredKnowledge(input: {
  root: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  /** Whether a generation materializes the snapshot of this scan. */
  materialized: boolean;
  issues: KnowledgeLintIssue[];
  /** Asked for what a claim or a relation cites and the scan does not hold. */
  evidence: EvidenceOutsideScan | undefined;
  /** The concept registry as the caller just read it; without it every file is read here. */
  preparedConcepts: ConceptRegistryReading | undefined;
}): Promise<number> {
  const { root, scan, materialized, issues, evidence } = input;
  const concepts = input.preparedConcepts?.concepts ?? (await loadStoredConcepts(root));
  const { versionIds: currentUnitVersions } = heldScanUnits(scan, {
    versionIds: new Set(concepts.flatMap(({ value }) => value?.sourceUnitVersionIds ?? [])),
    unitIds: new Set(),
  });
  const claims = await loadStoredClaims(root);
  const relations = await loadStoredRelations(root);
  const impact =
    claims.every((item) => item.value !== null) && relations.every((item) => item.value !== null)
      ? await analyzeRepositoryKnowledgeImpact({
          repositoryRoot: root,
          scan,
          ...(evidence === undefined ? {} : { evidence }),
        })
      : null;
  const impactBySubject = new Map(
    impact?.items.map((item) => [`${item.subjectKind}:${item.subjectId}`, item]),
  );
  await lintConcepts({ root, concepts, currentUnitVersions, materialized, issues });
  const conceptIds = new Set(
    concepts.flatMap((item) => (item.value === null ? [] : [item.value.conceptId])),
  );
  lintClaims(claims, conceptIds, impactBySubject, issues);
  lintRelations(relations, conceptIds, impactBySubject, issues);
  return concepts.filter((item) => item.value !== null).length;
}
