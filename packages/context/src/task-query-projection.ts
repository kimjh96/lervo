import { canonicalHash, identifySearchQuery, searchTerms } from "@lervo/search";

/** The build of the local projector: it selects and bounds the caller's own words, and adds none. */
export const taskQueryProjectorBuild = canonicalHash({
  id: "lervo.task-query.local",
  version: 3,
});

const MAXIMUM_INTENT_WORDS = 32;

function packWords(
  text: string,
  maximumTerms: number,
  maximumCharacters: number,
): { text: string; terms: number; omitted: string[] } {
  const words: string[] = [];
  const omitted: string[] = [];
  let terms = 0;
  let characters = 0;
  for (const word of text.trim().split(/\s+/u)) {
    if (!/[\p{L}\p{N}]/u.test(word.normalize("NFKC"))) continue;
    const count = searchTerms(word, "corpus_invalid").length;
    const addedCharacters = word.length + (words.length ? 1 : 0);
    if (terms + count > maximumTerms || characters + addedCharacters > maximumCharacters) {
      omitted.push(word);
      continue;
    }
    words.push(word);
    terms += count;
    characters += addedCharacters;
  }
  return { text: words.join(" "), terms, omitted };
}

/**
 * `omittedWords` names each word of the request and each target path the bounded query leaves out,
 * so a caller can say what was not searched. A continuation is only context for a short request,
 * so its left-out words are not listed.
 */
export function projectTaskQuery(input: {
  intent: string;
  continuation?: string;
  targetPaths?: readonly string[];
}): {
  query: string;
  build: string;
  inputDigest: string;
  providerCalls: 0;
  omittedWords: string[];
} {
  if (Buffer.byteLength(JSON.stringify(input)) > 16384 || (input.targetPaths?.length ?? 0) > 64)
    throw new TypeError("Task query projection exceeds its input bound.");
  const intentWords = input.intent.trim().split(/\s+/u);
  const intent = intentWords.slice(0, MAXIMUM_INTENT_WORDS).join(" ");
  const continuation = input.continuation?.trim().replace(/\s+/gu, " ") ?? "";
  const context =
    intent.length < 32 && continuation
      ? `${intent} ${packWords(continuation, 32, 160).text}`
      : intent;
  // Count with the search engine's tokenizer: a path or hyphenated identifier is several terms.
  // Admit whole words so a byte/character budget cannot silently change an identifier.
  const targets = packWords((input.targetPaths ?? []).join(" "), 10, 100);
  const primary = packWords(context, 32 - targets.terms, 320);
  const query = [primary.text, targets.text].filter(Boolean).join(" ");
  identifySearchQuery(query);
  const searched = new Set(query.split(" "));
  const given = new Set(intentWords);
  const leftOut = [
    ...primary.omitted.filter((word) => given.has(word)),
    ...intentWords
      .slice(MAXIMUM_INTENT_WORDS)
      .filter((word) => /[\p{L}\p{N}]/u.test(word.normalize("NFKC"))),
    ...targets.omitted,
  ];
  return {
    query,
    build: taskQueryProjectorBuild,
    inputDigest: canonicalHash(input),
    providerCalls: 0,
    omittedWords: [...new Set(leftOut)].filter((word) => !searched.has(word)),
  };
}
