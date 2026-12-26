import type { SearchHit, SearchSourceInput } from "@lervo/search";

export type LexicalV2FieldName = SearchHit["matchedFields"][number];

/** One field of a source, as given. */
export interface LexicalV2SourceField {
  name: LexicalV2FieldName;
  value: string;
  weight: number;
}

/** How often a field holds each term, and each part of its compound identifiers. */
export interface LexicalV2FieldAnalysis {
  exactFrequencies: ReadonlyMap<string, number>;
  identifierFrequencies: ReadonlyMap<string, number>;
}

function frequencyMap(terms: readonly string[]): ReadonlyMap<string, number> {
  const frequencies = new Map<string, number>();
  for (const term of terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  return frequencies;
}

const TERM_PATTERN = /[\p{L}\p{N}]+/gu;
const IDENTIFIER_BOUNDARY_PATTERN = /[\p{Ll}\p{N}]\p{Lu}|\p{Lu}\p{Lu}\p{Ll}|\p{L}\p{N}|\p{N}\p{L}/u;

function identifierTerms(canonical: string, excludedTerms: ReadonlySet<string>): string[] {
  const terms: string[] = [];
  for (const rawTerm of canonical.match(TERM_PATTERN) ?? []) {
    if (!IDENTIFIER_BOUNDARY_PATTERN.test(rawTerm)) continue;
    const separated = rawTerm
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
      .replace(/(\p{L})(\p{N})|(\p{N})(\p{L})/gu, "$1$3 $2$4")
      .toLowerCase();
    for (const term of separated.match(TERM_PATTERN) ?? []) {
      if (!excludedTerms.has(term)) terms.push(term);
    }
  }
  return terms;
}

export function lexicalV2IdentifierTerms(
  value: string,
  excludedTerms: ReadonlySet<string> = new Set(),
): string[] {
  return identifierTerms(value.normalize("NFKC"), excludedTerms);
}

/** How much one term of a field counts, by the field that holds it. */
const FIELD_WEIGHTS = { title: 12, path: 8, label: 10, text: 2 } as const;

/** The fields a source is indexed under, with their weights; an empty field is not indexed. */
export function lexicalV2SourceFields(source: SearchSourceInput): LexicalV2SourceField[] {
  return [
    { name: "title" as const, value: source.title ?? "", weight: FIELD_WEIGHTS.title },
    { name: "path" as const, value: source.path ?? "", weight: FIELD_WEIGHTS.path },
    ...source.labels.map((label) => ({
      name: "label" as const,
      value: label,
      weight: FIELD_WEIGHTS.label,
    })),
    { name: "text" as const, value: source.text, weight: FIELD_WEIGHTS.text },
  ].filter((field) => field.value.length > 0);
}

export function analyzeLexicalV2Field(value: string): LexicalV2FieldAnalysis {
  const canonical = value.normalize("NFKC");
  const normalized = normalizeCanonicalField(canonical);
  const exactTerms = normalized.match(TERM_PATTERN) ?? [];
  const exactTermSet = new Set(exactTerms);
  return {
    exactFrequencies: frequencyMap(exactTerms),
    identifierFrequencies: frequencyMap(identifierTerms(canonical, exactTermSet)),
  };
}

export function normalizeLexicalV2Field(value: string): string {
  return normalizeCanonicalField(value.normalize("NFKC"));
}

function normalizeCanonicalField(canonical: string): string {
  return canonical.toLocaleLowerCase("und").replace(/\s+/gu, " ").trim();
}

const GRAM_LENGTH = 3;
/** Terms outside these lengths have too few grams to compare, or are not words. */
const MINIMUM_GRAM_TERM_LENGTH = 4;
const MAXIMUM_GRAM_TERM_LENGTH = 48;

export function lexicalV2Trigrams(term: string): string[] {
  const characters = [...term];
  if (
    characters.length < MINIMUM_GRAM_TERM_LENGTH ||
    characters.length > MAXIMUM_GRAM_TERM_LENGTH ||
    !/^[a-z0-9]+$/u.test(term) ||
    /^\p{N}+$/u.test(term)
  ) {
    return [];
  }
  const grams = new Set<string>();
  for (let index = 0; index <= characters.length - GRAM_LENGTH; index += 1) {
    grams.add(characters.slice(index, index + GRAM_LENGTH).join(""));
  }
  return [...grams].sort();
}
