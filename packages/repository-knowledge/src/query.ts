import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { queryPreparationBuild } from "./preparation-build.js";
import {
  preparedCorpusWitness,
  reusablePreparedCorpus,
  type PreparedCorpus,
  type PreparedCorpusKey,
} from "./prepared-corpus.js";
import {
  prepareKnowledgeQueryCorpus,
  type FreshPreparedCorpus,
} from "./query-corpus-preparation.js";
import {
  evaluateKnowledgeQuery,
  PreparedEntryTerms,
  type KnowledgeQueryInput,
  type PreparedKnowledgeQueryData,
} from "./query-evaluation.js";
import { generatedKnowledgePaths } from "./repository-publication-files.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type {
  KnowledgeQueryResult,
  PreparedRepositoryKnowledgeQueryRanker,
  RepositoryKnowledgeQueryRanker,
  RepositoryKnowledgeScanOptions,
  UnstoredPreparationCache,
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
     * whose stat stamp is unchanged keeps its earlier reading (ADR-0829), and a corpus whose code,
     * inputs, repository, and stored knowledge are unchanged is reused whole (ADR-0837).
     */
    preparationCache?: "reuse" | "disabled";
    /**
     * Stops preparation between stages once the caller gives up; only the per-file caches of the
     * scan it reached are stored then (ADR-0838).
     */
    signal?: AbortSignal;
  }): Promise<RepositoryKnowledgeQueryIndex> {
    const signal = input.signal;
    const root = resolve(input.repositoryRoot);
    await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
    const project = await loadProjectManifest(root);
    const policy = await loadRepositoryKnowledgePolicy(root);
    // The evidence window moves whenever execution events are recorded, so it is read apart from
    // the scan and its inputs; only a citation the repository does not hold asks it (ADR-0840).
    const evidence =
      input.supplementalSources === undefined
        ? undefined
        : new SupplementalEvidenceUnits(
            project.projectId,
            input.supplementalSources,
            policy.limits.maxFileBytes,
          );
    const scan: RepositoryKnowledgeScanInput = {
      repositoryRoot: root,
      projectId: project.projectId,
      policy,
      generatedPaths: await generatedKnowledgePaths(root),
      ...(input.sourceUnitFailureMode === undefined
        ? {}
        : { sourceUnitFailureMode: input.sourceUnitFailureMode }),
      ...(signal === undefined ? {} : { signal }),
    };
    const store =
      input.preparationCache === "disabled" ? undefined : new PreparationCacheStore(root, Date.now);
    const key: PreparedCorpusKey | undefined =
      store === undefined
        ? undefined
        : { build: await queryPreparationBuild(), inputs: repositoryScanInputsDigest(scan) };
    // One observation of the repository serves both the reuse check and a fresh scan after a miss.
    const observations = new RepositoryScanObservations(Date.now);
    let corpus =
      store === undefined || key === undefined
        ? null
        : await reusablePreparedCorpus({
            store,
            key,
            policy,
            observations,
            ...(evidence === undefined ? {} : { evidence }),
            ...(signal === undefined ? {} : { signal }),
          });
    let fresh: FreshPreparedCorpus | null = null;
    if (corpus === null) {
      fresh = await prepareKnowledgeQueryCorpus({
        scan,
        store: store === undefined || key === undefined ? undefined : { cache: store, key },
        observations,
        ...(evidence === undefined ? {} : { evidence }),
        ...(signal === undefined ? {} : { signal }),
      });
      corpus = fresh.corpus;
    }
    signal?.throwIfAborted();
    const ranker = await input.ranker?.prepare(
      rankedDocuments(corpus),
      store === undefined ? undefined : { previousProjection: await store.read("ranker") },
    );
    signal?.throwIfAborted();
    const unstoredPreparationCaches =
      store === undefined || key === undefined
        ? []
        : await storePreparation({ store, key, fresh, ranker });
    return new RepositoryKnowledgeQueryIndex({
      ...corpus,
      unstoredPreparationCaches,
      entryTerms: new PreparedEntryTerms(),
      ...(ranker === undefined ? {} : { ranker }),
    });
  }

  query(input: KnowledgeQueryInput): KnowledgeQueryResult {
    return evaluateKnowledgeQuery(this.data, input);
  }
}

/** The corpus as the ranker's documents: identity, labels, and search text. */
function rankedDocuments(corpus: PreparedCorpus) {
  return corpus.entries.map((entry) => ({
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
  }));
}

/**
 * Stores what this preparation computed. A fresh corpus's caches and concept reads are stored
 * first, and its witness only once every concept read it names is stored.
 */
async function storePreparation(input: {
  store: PreparationCacheStore;
  key: PreparedCorpusKey;
  fresh: FreshPreparedCorpus | null;
  ranker: PreparedRepositoryKnowledgeQueryRanker | undefined;
}): Promise<UnstoredPreparationCache[]> {
  const { store, fresh } = input;
  const unstored = [
    ...(fresh?.unstoredScanCaches ?? []),
    ...(await store.write([
      ...(fresh?.caches ?? []),
      ["ranker", input.ranker?.preparationProjection],
    ])),
  ];
  const witness =
    fresh === null
      ? null
      : preparedCorpusWitness({
          key: input.key,
          corpus: fresh.corpus,
          entries: fresh.witnessed,
          fingerprint: fresh.fingerprint,
          reads: fresh.reads,
          evidence: fresh.evidence,
        });
  if (witness === null || unstored.some(({ cache }) => cache === "corpus")) return unstored;
  return [...unstored, ...(await store.write([witness]))];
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
