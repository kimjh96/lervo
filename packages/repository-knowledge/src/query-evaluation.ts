import { inOneOrder } from "@lervo/name-order-contract";

import { queryTargetsHistory } from "./historical-documents.js";
import { documentsNamedIn } from "./named-documents.js";
import { rankWithTaskCanon, type TaskCanon } from "./task-canon.js";
import type {
  KnowledgeQueryHit,
  KnowledgeQueryResult,
  PreparedRepositoryKnowledgeQueryRanker,
} from "./types.js";
import { withDocumentsLeftOut } from "./unsearched-documents.js";

/**
 * Ranks a prepared query index without any effect: lexical or ranker scoring, historical
 * withholding, and the task's canon. Preparation reads the repository; this only evaluates.
 */

function terms(value: string): string[] {
  return [
    ...new Set(
      value
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}]{2,}/gu) ?? [],
    ),
  ];
}

function hasLexicalTerm(values: ReadonlySet<string>, term: string): boolean {
  if (values.has(term)) return true;
  return /^[가-힣]{2,}$/u.test(term) && [...values].some((value) => value.startsWith(term));
}

interface EntryTermSets {
  title: ReadonlySet<string>;
  path: ReadonlySet<string>;
  body: ReadonlySet<string>;
}

/**
 * The terms each entry holds in its title, path, and search text. Only entries a query returns
 * or scores need them, so preparation does not compute them: with a ranker a query reads its
 * returned page, not every publication (ADR-0833). An entry's sets are kept once computed, so an
 * index that answers many queries reads each entry's text at most once, as preparation did.
 */
export class PreparedEntryTerms {
  private readonly sets = new WeakMap<PreparedKnowledgeEntry, EntryTermSets>();

  of(entry: PreparedKnowledgeEntry): EntryTermSets {
    const known = this.sets.get(entry);
    if (known !== undefined) return known;
    const sets = {
      title: new Set(terms(entry.hit.title)),
      path: new Set(terms(entry.hit.path)),
      body: new Set(terms(entry.searchText)),
    };
    this.sets.set(entry, sets);
    return sets;
  }
}

function entryMatches(sets: EntryTermSets, queryTerms: readonly string[]) {
  return queryTerms.map((term) => ({
    term,
    title: hasLexicalTerm(sets.title, term),
    path: hasLexicalTerm(sets.path, term),
    body: hasLexicalTerm(sets.body, term),
  }));
}

function matchedTermsOf(matches: ReturnType<typeof entryMatches>): string[] {
  return matches.filter((match) => match.title || match.path || match.body).map((m) => m.term);
}

export interface PreparedKnowledgeEntry {
  hit: Omit<KnowledgeQueryHit, "score" | "matchedTerms">;
  searchText: string;
  /** Determines `searchText` without its bytes: equal keys mean equal search text. */
  searchKey: string;
  historical: boolean;
}

export interface PreparedKnowledgeQueryData {
  coverage: KnowledgeQueryResult["coverage"];
  skippedForBudget: KnowledgeQueryResult["skippedForBudget"];
  retention: KnowledgeQueryResult["retention"];
  unsearchedDocuments: KnowledgeQueryResult["unsearchedDocuments"];
  unstoredPreparationCaches: KnowledgeQueryResult["unstoredPreparationCaches"];
  sourceSnapshotId: string;
  impactReportId: string;
  entries: readonly PreparedKnowledgeEntry[];
  entryTerms: PreparedEntryTerms;
  ranker?: PreparedRepositoryKnowledgeQueryRanker;
}

export interface KnowledgeQueryInput {
  query: string;
  limit?: number;
  /** The canonical documents that name the task's target paths (ADR-0556, ADR-0903). */
  canon?: TaskCanon;
  /**
   * The request as it was written, before `query` was cut to the search bounds. The documents it
   * names come first, however long it is (ADR-0929).
   */
  request?: string;
}

/** How deep the search ranks when canon joins it, so a shorter page is ordered the same way. */
const CANON_RANKED_DEPTH = 32;
const NO_CANON: TaskCanon = { named: [], nearby: [] };

export function evaluateKnowledgeQuery(
  data: PreparedKnowledgeQueryData,
  input: KnowledgeQueryInput,
): KnowledgeQueryResult {
  const rankedHits: KnowledgeQueryHit[] = [];
  const leftOut = new Set(data.ranker?.leftOut);
  const canon = input.canon ?? NO_CANON;
  const requested =
    input.request === undefined
      ? []
      : documentsNamedIn(
          input.request,
          data.entries.map((entry) => entry.hit.path),
        );
  const joinsCanon = requested.length + canon.named.length + canon.nearby.length > 0;
  const rankedLimit = Math.max(input.limit ?? 20, joinsCanon ? CANON_RANKED_DEPTH : 0);
  const queryTerms = terms(input.query);
  // Historical documents are excluded from default retrieval and labelled when history is asked.
  const includeHistorical = queryTargetsHistory(input.query);
  const eligible = (entry: PreparedKnowledgeEntry): boolean =>
    includeHistorical || !entry.historical;
  const historicalLabel = (entry: PreparedKnowledgeEntry) =>
    entry.historical ? { historical: true as const } : {};
  const toHit = (entry: PreparedKnowledgeEntry, score: number): KnowledgeQueryHit => ({
    ...entry.hit,
    ...historicalLabel(entry),
    score,
    matchedTerms: matchedTermsOf(entryMatches(data.entryTerms.of(entry), queryTerms)),
  });
  const byPath = new Map(
    joinsCanon ? data.entries.filter(eligible).map((entry) => [entry.hit.path, entry]) : [],
  );
  const unrankedHit = (path: string): KnowledgeQueryHit | undefined => {
    const entry = byPath.get(path);
    return entry === undefined ? undefined : toHit(entry, 1);
  };
  if (data.ranker !== undefined) {
    const byConcept = new Map(data.entries.map((entry) => [entry.hit.conceptId, entry]));
    // Withheld documents are excluded inside the ranker, so the limit stays within the
    // engine's bound however many historical documents the repository holds.
    const withheld = new Set(
      data.entries.filter((entry) => !eligible(entry)).map((entry) => entry.hit.conceptId),
    );
    const ranked = data.ranker.rank({
      query: input.query,
      limit: rankedLimit,
      ...(withheld.size === 0 ? {} : { exclude: withheld }),
    });
    const observed = new Set<string>();
    for (const item of ranked) {
      const entry = byConcept.get(item.conceptId);
      if (
        entry === undefined ||
        observed.has(item.conceptId) ||
        !Number.isSafeInteger(item.score) ||
        item.score <= 0
      ) {
        throw new TypeError("The repository knowledge ranker returned an invalid result.");
      }
      observed.add(item.conceptId);
      if (eligible(entry) && rankedHits.length < rankedLimit)
        rankedHits.push(toHit(entry, item.score));
    }
  } else {
    for (const entry of data.entries) {
      if (!eligible(entry)) continue;
      const matches = entryMatches(data.entryTerms.of(entry), queryTerms);
      const matchedTerms = matchedTermsOf(matches);
      if (matchedTerms.length === 0) continue;
      const score = matches.reduce(
        (total, match) =>
          total + (match.title ? 8 : 0) + (match.path ? 4 : 0) + (match.body ? 1 : 0),
        0,
      );
      rankedHits.push({ ...entry.hit, ...historicalLabel(entry), score, matchedTerms });
    }
  }
  const selectedHits =
    data.ranker === undefined
      ? rankedHits
          .sort((left, right) => right.score - left.score || inOneOrder(left.path, right.path))
          .filter((hit) => hit.score >= Math.max(1, Math.ceil((rankedHits[0]?.score ?? 0) / 10)))
          .slice(0, rankedLimit)
      : rankedHits;
  return {
    schemaVersion: 1,
    query: input.query,
    coverage: data.coverage,
    skippedForBudget: data.skippedForBudget,
    retention: data.retention,
    unsearchedDocuments: withDocumentsLeftOut(
      data.unsearchedDocuments,
      data.entries
        .filter((entry) => leftOut.has(entry.hit.conceptId) && eligible(entry))
        .map((entry) => entry.hit.path),
    ),
    unstoredPreparationCaches: data.unstoredPreparationCaches,
    semantics: "recommended",
    ...(data.ranker === undefined
      ? {}
      : {
          ranking: {
            engine: { ...data.ranker.engine },
            adapterBuildId: data.ranker.adapterBuildId,
          },
        }),
    sourceSnapshotId: data.sourceSnapshotId,
    impactReportId: data.impactReportId,
    hits: rankWithTaskCanon(selectedHits, canon, unrankedHit, input.limit ?? 20, requested),
  };
}
