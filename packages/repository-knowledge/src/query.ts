import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { queryPreparationBuild } from "./preparation-build.js";
import { rankedDocuments } from "./ranked-documents.js";
import {
  keptPreparedCorpus,
  preparedCorpusWitness,
  type PreparedCorpus,
  type PreparedCorpusKey,
} from "./prepared-corpus.js";
import { patchedPreparedCorpus } from "./patched-corpus.js";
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
import { StoppedPatchReadings } from "./stopped-patch-readings.js";
import {
  settlingStoppedPreparation,
  type UnstoredPreparationReport,
} from "./stopped-preparation.js";
import { SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { TaskCanon } from "./task-canon.js";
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
     * scan it reached (ADR-0838), or the files its patch finished (ADR-0990), are stored then.
     */
    signal?: AbortSignal;
    /** "result" for a caller whose output names the caches that were not stored (ADR-0838). */
    unstoredTo?: UnstoredPreparationReport | undefined;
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
    const kept =
      store === undefined || key === undefined
        ? undefined
        : { cache: store, key, readings: new StoppedPatchReadings(store, key) };
    const prepared = async () => {
      const { corpus, fresh } = await preparedCorpus({
        scan,
        store: kept,
        observations: new RepositoryScanObservations(Date.now),
        ...(evidence === undefined ? {} : { evidence }),
        ...(signal === undefined ? {} : { signal }),
      });
      signal?.throwIfAborted();
      const ranker = await input.ranker?.prepare(
        rankedDocuments(corpus.entries),
        store === undefined ? undefined : { previousProjection: await store.read("ranker") },
      );
      signal?.throwIfAborted();
      return { corpus, fresh, ranker };
    };
    const stored = async () => {
      const { corpus, fresh, ranker } = await prepared().catch(async (error: unknown) => {
        // Whichever stage was stopped, what the patch finished before it is not read again.
        if (signal?.aborted === true) await kept?.readings.keep();
        throw error;
      });
      const unstoredPreparationCaches =
        kept === undefined ? [] : await storePreparation({ store: kept, fresh, ranker });
      // A deadline that passed while the caches were stored leaves nobody to hear the result.
      signal?.throwIfAborted();
      return { corpus, ranker, unstoredPreparationCaches };
    };
    const { corpus, ranker, unstoredPreparationCaches } = await (store === undefined
      ? stored()
      : settlingStoppedPreparation({ root, store, unstoredTo: input.unstoredTo }, stored));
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

/** Where one preparation reads and leaves its caches, and the readings its patch may leave. */
interface PreparationStore {
  cache: PreparationCacheStore;
  key: PreparedCorpusKey;
  readings: StoppedPatchReadings;
}

/**
 * The kept corpus when nothing it was read from moved, the kept corpus with the edited files read
 * again when only they moved (ADR-0990), and otherwise one prepared from the whole repository. One
 * observation of the repository serves the check, the patch, and the scan after a miss.
 */
async function preparedCorpus(
  input: Omit<Parameters<typeof prepareKnowledgeQueryCorpus>[0], "store"> & {
    store: PreparationStore | undefined;
  },
): Promise<{ corpus: PreparedCorpus; fresh: FreshPreparedCorpus | null }> {
  const { store, scan, observations, evidence, signal } = input;
  if (store !== undefined) {
    const kept = await keptPreparedCorpus({
      store: store.cache,
      key: store.key,
      policy: scan.policy,
      observations,
      ...(evidence === undefined ? {} : { evidence }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (kept !== null && "unchanged" in kept) return { corpus: kept.unchanged, fresh: null };
    const patched =
      kept === null
        ? null
        : await patchedPreparedCorpus({
            scan,
            store,
            kept: kept.changed,
            readings: store.readings,
            ...(evidence === undefined ? {} : { evidence }),
            ...(signal === undefined ? {} : { signal }),
          });
    if (patched !== null) return { corpus: patched.corpus, fresh: patched };
  }
  const fresh = await prepareKnowledgeQueryCorpus(input);
  return { corpus: fresh.corpus, fresh };
}

/**
 * Stores what this preparation computed. A fresh corpus's caches and concept reads are stored
 * first, and its witness only once every concept read it names is stored. What stopped patches left
 * goes last: until the witness is stored, the next patch still starts from the corpus before it.
 */
async function storePreparation(input: {
  store: PreparationStore;
  fresh: FreshPreparedCorpus | null;
  ranker: PreparedRepositoryKnowledgeQueryRanker | undefined;
}): Promise<UnstoredPreparationCache[]> {
  const { fresh } = input;
  const { cache: store, key, readings } = input.store;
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
          key,
          corpus: fresh.corpus,
          entries: fresh.witnessed,
          fingerprint: fresh.fingerprint,
          reads: fresh.reads,
          evidence: fresh.evidence,
        });
  if (witness === null || unstored.some(({ cache }) => cache === "corpus")) return unstored;
  unstored.push(...(await store.write([witness])));
  if (unstored.some(({ cache }) => cache === "corpus-witness")) return unstored;
  return [...unstored, ...(await readings.empty())];
}

export async function queryRepositoryKnowledge(input: {
  repositoryRoot: string;
  query: string;
  limit?: number;
  canon?: TaskCanon;
  request?: string;
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  ranker?: RepositoryKnowledgeQueryRanker;
  signal?: AbortSignal;
  unstoredTo?: UnstoredPreparationReport;
}): Promise<KnowledgeQueryResult> {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: input.repositoryRoot,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.unstoredTo === undefined ? {} : { unstoredTo: input.unstoredTo }),
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    ...(input.ranker === undefined ? {} : { ranker: input.ranker }),
  });
  return index.query({
    query: input.query,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.canon === undefined ? {} : { canon: input.canon }),
    ...(input.request === undefined ? {} : { request: input.request }),
  });
}
