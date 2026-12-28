import { canonicalHash, sha256 } from "./integrity.js";
import type { SearchSourceInput } from "./types.js";
import { SearchError } from "./types.js";
import { assertSourceReference, assertText } from "./validation.js";

export const SEARCH_MAX_SOURCES = 4096;
export const SEARCH_MAX_SOURCE_CHARACTERS = 131_072;
export const SEARCH_MAX_TOTAL_CHARACTERS = 16 * 1024 * 1024;

export interface PreparedSearchCorpus {
  sources: SearchSourceInput[];
  indexSources: Array<{
    kind: SearchSourceInput["kind"];
    sourceId: string;
    contentHash: string;
    path?: string;
    searchProjectionHash: string;
  }>;
  corpusDigest: string;
}

const reusableSearchCorpora = new WeakSet<PreparedSearchCorpus>();

function freezeSearchSource(source: SearchSourceInput): void {
  Object.freeze(source.labels);
  Object.freeze(source);
}

/**
 * Prepares an immutable corpus that another core index can safely reuse without
 * repeating validation, cloning, sorting, or hashing.
 */
export function prepareReusableSearchCorpus(
  inputs: readonly SearchSourceInput[],
): PreparedSearchCorpus {
  const corpus = prepareSearchCorpus(inputs);
  for (const source of corpus.sources) freezeSearchSource(source);
  for (const source of corpus.indexSources) Object.freeze(source);
  Object.freeze(corpus.sources);
  Object.freeze(corpus.indexSources);
  Object.freeze(corpus);
  reusableSearchCorpora.add(corpus);
  return corpus;
}

export function assertReusableSearchCorpus(
  corpus: PreparedSearchCorpus,
): asserts corpus is PreparedSearchCorpus {
  if (!reusableSearchCorpora.has(corpus)) {
    throw new SearchError(
      "corpus_invalid",
      "A reusable search corpus must be created by the core preparation boundary.",
    );
  }
}

export function searchSourceKey(source: Pick<SearchSourceInput, "kind" | "sourceId">): string {
  return `${source.kind.length}:${source.kind}${source.sourceId}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Answers the projection hash that an earlier preparation computed for a source under its
 * `projectionKey`. It may answer only keys whose sources passed this boundary's checks.
 */
export type RecallSearchProjection = (projectionKey: string) => string | undefined;

function assertSourceContent(input: SearchSourceInput): void {
  if (
    input.text.length < 1 ||
    input.text.length > SEARCH_MAX_SOURCE_CHARACTERS ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.text)
  ) {
    throw new SearchError("corpus_invalid", "The search source content contract is invalid.");
  }
  const labels = input.labels as readonly unknown[];
  if (
    labels.length > 32 ||
    labels.some((label) => {
      if (typeof label !== "string") return true;
      try {
        assertText(label, 200, "corpus_invalid");
        return false;
      } catch {
        return true;
      }
    })
  ) {
    throw new SearchError("corpus_invalid", "The search source label contract is invalid.");
  }
  if (input.title !== undefined) assertText(input.title, 500, "corpus_invalid");
}

/** The source's declared fields only. Strings are immutable, so only the containers are new. */
function ownedSource(input: SearchSourceInput): SearchSourceInput {
  return {
    kind: input.kind,
    sourceId: input.sourceId,
    contentHash: input.contentHash,
    ...(input.path === undefined ? {} : { path: input.path }),
    ...(input.title === undefined ? {} : { title: input.title }),
    labels: [...input.labels],
    text: input.text,
    ...(input.projectionKey === undefined ? {} : { projectionKey: input.projectionKey }),
  };
}

/** What a source takes of the corpus's total characters. */
function sourceCharacters(source: Pick<SearchSourceInput, "text" | "title" | "labels">): number {
  let characters = source.text.length + (source.title?.length ?? 0);
  for (const label of source.labels) characters += label.length;
  return characters;
}

/**
 * The groups of sources one corpus can hold, taken in the given order. A group is taken whole or
 * not at all, and one that does not fit leaves its room to the groups after it.
 */
export function searchSourcesWithinCorpus<Group extends { sources: readonly SearchSourceInput[] }>(
  groups: readonly Group[],
): { held: Group[]; leftOut: Group[] } {
  const held: Group[] = [];
  const leftOut: Group[] = [];
  let sources = 0;
  let characters = 0;
  for (const group of groups) {
    const size = group.sources.reduce((sum, source) => sum + sourceCharacters(source), 0);
    const fits =
      sources + group.sources.length <= SEARCH_MAX_SOURCES &&
      characters + size <= SEARCH_MAX_TOTAL_CHARACTERS;
    (fits ? held : leftOut).push(group);
    if (!fits) continue;
    sources += group.sources.length;
    characters += size;
  }
  return { held, leftOut };
}

/**
 * Validates, copies, orders, and hashes a corpus. A source whose `projectionKey` `recall`
 * answers keeps its recalled projection hash, and its text, title, and labels are not read
 * again: the key promises the values that earlier preparation checked.
 */
export function prepareSearchCorpus(
  inputs: readonly SearchSourceInput[],
  recall?: RecallSearchProjection,
): PreparedSearchCorpus {
  if (!Array.isArray(inputs) || inputs.length > SEARCH_MAX_SOURCES) {
    throw new SearchError(
      "corpus_limit_exceeded",
      "The search source count exceeds the safe limit.",
    );
  }
  const seen = new Set<string>();
  let characters = 0;
  const prepared = inputs
    .map((input) => {
      assertSourceReference(input);
      if (typeof input.text !== "string") {
        throw new SearchError("corpus_invalid", "The search source content contract is invalid.");
      }
      if (!Array.isArray(input.labels)) {
        throw new SearchError("corpus_invalid", "The search source label contract is invalid.");
      }
      if (input.projectionKey !== undefined) {
        assertText(input.projectionKey, 200, "corpus_invalid");
      }
      const projection =
        input.projectionKey === undefined ? undefined : recall?.(input.projectionKey);
      if (projection === undefined) assertSourceContent(input);
      const key = searchSourceKey(input);
      if (seen.has(key))
        throw new SearchError(
          "corpus_invalid",
          "Search source kind and ID coordinates are duplicated.",
        );
      seen.add(key);
      characters += sourceCharacters(input);
      if (characters > SEARCH_MAX_TOTAL_CHARACTERS) {
        throw new SearchError(
          "corpus_limit_exceeded",
          "The total search corpus size exceeds the safe limit.",
        );
      }
      return { key, source: ownedSource(input), projection };
    })
    .sort((left, right) => compareText(left.key, right.key));
  // The fields are in canonical order, so plain JSON of them is their canonical JSON.
  const indexSources = prepared.map(({ source, projection }) => ({
    contentHash: source.contentHash,
    kind: source.kind,
    ...(source.path === undefined ? {} : { path: source.path }),
    searchProjectionHash:
      projection ??
      canonicalHash({
        title: source.title ?? null,
        labels: [...source.labels].sort(),
        text: source.text,
      }),
    sourceId: source.sourceId,
  }));
  return {
    sources: prepared.map(({ source }) => source),
    indexSources,
    corpusDigest: sha256(JSON.stringify(indexSources)),
  };
}
