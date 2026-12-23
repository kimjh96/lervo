import { canonicalHash, identifySearchQuery, searchTerms } from "@lervo/search";

/** The build of the local projector: it selects and bounds the caller's own words, and adds none. */
export const taskQueryProjectorBuild = canonicalHash({
  id: "lervo.task-query.local",
  version: 3,
});

function packWords(
  text: string,
  maximumTerms: number,
  maximumCharacters: number,
): { text: string; terms: number } {
  const words: string[] = [];
  let terms = 0;
  let characters = 0;
  for (const word of text.trim().split(/\s+/u)) {
    if (!/[\p{L}\p{N}]/u.test(word.normalize("NFKC"))) continue;
    const count = searchTerms(word, "corpus_invalid").length;
    const addedCharacters = word.length + (words.length ? 1 : 0);
    if (terms + count > maximumTerms || characters + addedCharacters > maximumCharacters) continue;
    words.push(word);
    terms += count;
    characters += addedCharacters;
  }
  return { text: words.join(" "), terms };
}
export function projectTaskQuery(input: {
  intent: string;
  continuation?: string;
  targetPaths?: readonly string[];
}): { query: string; build: string; inputDigest: string; providerCalls: 0 } {
  if (Buffer.byteLength(JSON.stringify(input)) > 16384 || (input.targetPaths?.length ?? 0) > 64)
    throw new TypeError("Task query projection exceeds its input bound.");
  const intent = input.intent.trim().split(/\s+/u).slice(0, 32).join(" ");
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
  return {
    query,
    build: taskQueryProjectorBuild,
    inputDigest: canonicalHash(input),
    providerCalls: 0,
  };
}
