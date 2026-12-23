import { queryTargetsHistory } from "./historical-documents.js";
import type {
  KnowledgeQueryHit,
  KnowledgeQueryResult,
  PreparedRepositoryKnowledgeQueryRanker,
} from "./types.js";

/**
 * Ranks a prepared query index without any effect: lexical or ranker scoring, historical
 * withholding, and preferred documents. Preparation reads the repository; this only evaluates.
 */

function terms(value: string): string[] {
  return [
    ...new Set(
      value
        .normalize("NFKC")
        .toLocaleLowerCase()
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
  /**
   * ADR-0556: canonical documents that name the task's target paths, weighted by how many they
   * name. Up to five come first, ties in ranked order; the rest of the list keeps its ranking.
   */
  preferred?: readonly { path: string; weight: number }[];
}

const MAXIMUM_PREFERRED_HITS = 5;
const PREFERRED_TIE_DEPTH = 32;

/**
 * Puts the strongest preferred documents first: more named target paths first, then the ranked
 * order, then path. Preferred documents outside the ranked hits join with their own entries.
 */
export function preferHits(
  ranked: readonly KnowledgeQueryHit[],
  preferred: readonly { path: string; weight: number }[],
  entries: readonly PreparedKnowledgeEntry[],
  eligible: (entry: PreparedKnowledgeEntry) => boolean,
  toHit: (entry: PreparedKnowledgeEntry, score: number) => KnowledgeQueryHit,
  limit: number,
): KnowledgeQueryHit[] {
  if (preferred.length === 0) return [...ranked];
  const position = new Map(ranked.map((hit, index) => [hit.path, index] as const));
  const byPath = new Map(entries.filter(eligible).map((entry) => [entry.hit.path, entry] as const));
  const chosen = preferred
    .filter((item) => item.weight > 0 && (position.has(item.path) || byPath.has(item.path)))
    .sort(
      (left, right) =>
        right.weight - left.weight ||
        (position.get(left.path) ?? Number.MAX_SAFE_INTEGER) -
          (position.get(right.path) ?? Number.MAX_SAFE_INTEGER) ||
        (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
    )
    .slice(0, MAXIMUM_PREFERRED_HITS)
    .map((item) => ranked[position.get(item.path) ?? -1] ?? toHit(byPath.get(item.path)!, 1));
  const first = new Set(chosen.map((hit) => hit.path));
  return [...chosen, ...ranked.filter((hit) => !first.has(hit.path))].slice(0, limit);
}

export function evaluateKnowledgeQuery(
  data: PreparedKnowledgeQueryData,
  input: KnowledgeQueryInput,
): KnowledgeQueryResult {
  const rankedHits: KnowledgeQueryHit[] = [];
  // Preferred documents break ties by a deeper ranked order than the returned page.
  const rankedLimit = Math.max(
    input.limit ?? 20,
    (input.preferred ?? []).length === 0 ? 0 : PREFERRED_TIE_DEPTH,
  );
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
          .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
          .filter((hit) => hit.score >= Math.max(1, Math.ceil((rankedHits[0]?.score ?? 0) / 10)))
          .slice(0, rankedLimit)
      : rankedHits;
  return {
    schemaVersion: 1,
    query: input.query,
    coverage: data.coverage,
    skippedForBudget: data.skippedForBudget,
    retention: data.retention,
    unsearchedDocuments: data.unsearchedDocuments,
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
    hits: preferHits(
      selectedHits,
      input.preferred ?? [],
      data.entries,
      eligible,
      toHit,
      input.limit ?? 20,
    ),
  };
}
