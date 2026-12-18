import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";
import { resolve } from "node:path";

import { loadDecisionTaxonomy, loadProjectManifest } from "@lervo/project";
import { archiveScopes, historicalDocumentMarker } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import {
  evaluateKnowledgeQuery,
  textTerms,
  type KnowledgeQueryInput,
  type PreparedKnowledgeEntry,
  type PreparedKnowledgeQueryData,
} from "./query-evaluation.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import { readPreparationCache, writePreparationCache } from "./preparation-cache-file.js";
import { RepositoryFileReadCache } from "./file-read-cache.js";
import { SourceUnitCache } from "./source-unit-cache.js";
import { ConceptSidecarCache } from "./concept-sidecar-cache.js";
import { generatedKnowledgePaths } from "./repository-publication-files.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import { observedOnlySource } from "./scan-retention.js";
import { citedFreshness } from "./concept-freshness.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import {
  loadStoredBundleSnapshots,
  loadStoredClaims,
  loadStoredConcepts,
  type StoredClaim,
} from "./store-reader.js";
import type {
  KnowledgeQueryResult,
  RepositoryKnowledgeQueryRanker,
  RepositoryKnowledgeScanOptions,
} from "./types.js";

export class RepositoryKnowledgeQueryIndex {
  private constructor(private readonly data: PreparedKnowledgeQueryData) {}

  static async prepare(input: {
    repositoryRoot: string;
    supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
    sourceUnitFailureMode?: RepositoryKnowledgeScanOptions["sourceUnitFailureMode"];
    ranker?: RepositoryKnowledgeQueryRanker;
    /**
     * Recompute all projections and read every source's bytes when disabled; when reused, a file
     * whose stat stamp is unchanged keeps its earlier reading (ADR-0829).
     */
    preparationCache?: "reuse" | "disabled";
    /** Stops preparation between stages, and stores no projection, once the caller gives up. */
    signal?: AbortSignal;
  }): Promise<RepositoryKnowledgeQueryIndex> {
    const signal = input.signal;
    const root = resolve(input.repositoryRoot);
    await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
    const project = await loadProjectManifest(root);
    const policy = await loadRepositoryKnowledgePolicy(root);
    const generated = await generatedKnowledgePaths(root);
    const sourceUnitCache =
      input.preparationCache === "disabled"
        ? undefined
        : new SourceUnitCache(await readPreparationCache(root, "source-units"));
    const fileReadCache =
      input.preparationCache === "disabled"
        ? undefined
        : new RepositoryFileReadCache(await readPreparationCache(root, "file-reads"), Date.now);
    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: project.projectId,
      policy,
      generatedPaths: generated,
      ...(sourceUnitCache === undefined ? {} : { sourceUnitCache }),
      ...(fileReadCache === undefined ? {} : { fileReadCache }),
      ...(input.sourceUnitFailureMode === undefined
        ? {}
        : { sourceUnitFailureMode: input.sourceUnitFailureMode }),
      ...(input.supplementalSources === undefined
        ? {}
        : { supplementalSources: input.supplementalSources }),
      ...(signal === undefined ? {} : { signal }),
    });
    const cacheSnapshot = sourceUnitCache?.snapshot();
    const fileReadSnapshot = fileReadCache?.snapshot();
    // Unchanged packed units need not stay alive during impact analysis and index construction.
    sourceUnitCache?.release();
    fileReadCache?.release();
    const currentUnits = new Set(scan.units.map((unit) => unit.unitVersionId));
    const currentPublication = repositoryKnowledgePublicationSnapshotId(scan);
    const bundleSnapshots = await loadStoredBundleSnapshots(root);
    const impact = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: root, scan });
    signal?.throwIfAborted();
    const conceptImpact = new Map(
      impact.items
        .filter((item) => item.subjectKind === "concept")
        .map((item) => [item.subjectId, item.freshness]),
    );
    const claimsByConcept = new Map<string, StoredClaim[]>();
    for (const stored of await loadStoredClaims(root)) {
      if (stored.value === null) continue;
      const values = claimsByConcept.get(stored.value.conceptId) ?? [];
      values.push(stored.value);
      claimsByConcept.set(stored.value.conceptId, values);
    }
    const archiveScopePaths = archiveScopes(await loadDecisionTaxonomy(root).catch(() => null));
    const conceptCache =
      input.preparationCache === "disabled"
        ? undefined
        : new ConceptSidecarCache(await readPreparationCache(root, "concept-sidecars"));
    const storedConcepts = await loadStoredConcepts(root, conceptCache);
    signal?.throwIfAborted();
    // A publication whose source text was not retained is not reread for the query either.
    const skippedPaths = new Set(scan.sources.filter(observedOnlySource).map((s) => s.path));
    const publications = await readKnowledgeQueryPublications(
      root,
      storedConcepts.filter(
        (stored) => stored.value === null || !skippedPaths.has(stored.value.path),
      ),
      Math.min(policy.limits.maxFileBytes, MAX_CONTEXT_SOURCE_BYTES),
    );
    signal?.throwIfAborted();
    const entries = publications.map((publication) =>
      preparedKnowledgeEntry(publication, {
        linkedClaims: claimsByConcept.get(publication.concept.conceptId) ?? [],
        freshness:
          conceptImpact.get(publication.concept.conceptId) ??
          citedFreshness(publication.concept, {
            currentUnits,
            observedOnly: skippedPaths.size > 0,
            compiledFrom: bundleSnapshots.get(publication.concept.path),
            currentPublication,
          }),
        archiveScopes: archiveScopePaths,
      }),
    );
    const ranker = await input.ranker?.prepare(
      entries.map((entry) => ({
        conceptId: entry.hit.conceptId,
        title: entry.hit.title,
        path: entry.hit.path,
        contentHash: entry.hit.contentHash,
        labels: [
          entry.hit.ownership,
          entry.hit.assurance,
          entry.hit.freshness,
          ...(entry.historical ? ["historical"] : []),
        ],
        text: entry.searchText,
      })),
      input.preparationCache === "disabled"
        ? undefined
        : {
            previousProjection: await readPreparationCache(root, "ranker"),
          },
    );
    signal?.throwIfAborted();
    if (fileReadSnapshot != null) await writePreparationCache(root, "file-reads", fileReadSnapshot);
    if (cacheSnapshot != null) await writePreparationCache(root, "source-units", cacheSnapshot);
    const conceptSnapshot = conceptCache?.snapshot();
    if (conceptSnapshot != null)
      await writePreparationCache(root, "concept-sidecars", conceptSnapshot);
    if (input.preparationCache !== "disabled" && ranker?.preparationProjection !== undefined)
      await writePreparationCache(root, "ranker", ranker.preparationProjection);
    return new RepositoryKnowledgeQueryIndex({
      coverage: scan.coverage,
      skippedForBudget: scan.skippedForBudget,
      retention: scan.retention,
      sourceSnapshotId: scan.snapshotId,
      impactReportId: impact.reportId,
      entries,
      ...(ranker === undefined ? {} : { ranker }),
    });
  }

  query(input: KnowledgeQueryInput): KnowledgeQueryResult {
    return evaluateKnowledgeQuery(this.data, input);
  }
}

/** One publication as the index holds it: its hit, its terms, its search text, and its history. */
function preparedKnowledgeEntry(
  {
    concept,
    content,
    contentHash,
  }: Awaited<ReturnType<typeof readKnowledgeQueryPublications>>[number],
  context: {
    linkedClaims: readonly StoredClaim[];
    freshness: KnowledgeQueryResult["hits"][number]["freshness"];
    archiveScopes: ReturnType<typeof archiveScopes>;
  },
): PreparedKnowledgeEntry {
  const assurance =
    context.linkedClaims.length > 0 || concept.assurance === "human_reviewed"
      ? "human_reviewed"
      : "unreviewed";
  const searchText = `${content}\n${context.linkedClaims.map((claim) => claim.statement).join("\n")}`;
  return {
    hit: {
      conceptId: concept.conceptId,
      title: concept.title,
      path: concept.path,
      ownership: concept.ownership,
      assurance,
      freshness: context.freshness,
      contentHash,
    },
    titleTerms: textTerms(concept.title),
    pathTerms: textTerms(concept.path),
    bodyTerms: textTerms(searchText),
    searchText,
    historical:
      concept.ownership === "user" &&
      historicalDocumentMarker({
        path: concept.path,
        content,
        archiveScopes: context.archiveScopes,
      }) !== null,
  };
}

export async function queryRepositoryKnowledge(input: {
  repositoryRoot: string;
  query: string;
  limit?: number;
  preferred?: readonly { path: string; weight: number }[];
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  ranker?: RepositoryKnowledgeQueryRanker;
  signal?: AbortSignal;
}): Promise<KnowledgeQueryResult> {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: input.repositoryRoot,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    ...(input.ranker === undefined ? {} : { ranker: input.ranker }),
  });
  return index.query({
    query: input.query,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.preferred === undefined ? {} : { preferred: input.preferred }),
  });
}
