import type { RepositoryKnowledgeRankerEntry } from "@lervo/repository-knowledge";
import { SEARCH_MAX_SOURCE_CHARACTERS, type SearchSourceInput } from "@lervo/search";

/**
 * How a document of any length enters a search corpus whose sources are bounded text.
 * One source outside the corpus contract refuses the whole corpus, so a document is brought
 * inside it here: a long one as several sources, each a run of whole sections (ADR-0906).
 */

const SEARCH_MAX_TITLE_CHARACTERS = 500;

/** A title is one line: the corpus refuses control characters in it, line breaks included. */
const TITLE_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

/** The largest cut at or before `end` that does not split a surrogate pair. */
function characterBoundary(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return end < text.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

/** A title as the corpus takes it: one line within its bound. */
export function searchTitle(title: string): string {
  const line = title.replace(TITLE_CONTROL_CHARACTERS, " ");
  return line.slice(0, characterBoundary(line, SEARCH_MAX_TITLE_CHARACTERS));
}

/** Where the part that starts at `start` ends: before a heading, else after a line, else mid-line. */
function partEnd(text: string, start: number): number {
  const bound = start + SEARCH_MAX_SOURCE_CHARACTERS;
  if (bound >= text.length) return text.length;
  const heading = text.lastIndexOf("\n#", bound - 1);
  if (heading > start) return heading + 1;
  const line = text.lastIndexOf("\n", bound - 1);
  if (line > start) return line + 1;
  return characterBoundary(text, bound);
}

/** The search sources that together hold one document, in document order. */
export function searchSourceParts(entry: RepositoryKnowledgeRankerEntry): SearchSourceInput[] {
  const { text } = entry;
  const source = {
    kind: "verified_knowledge" as const,
    sourceId: entry.conceptId,
    contentHash: entry.contentHash,
    path: entry.path,
    title: searchTitle(entry.title),
    labels: entry.labels,
  };
  const { projectionKey } = entry;
  if (text.length <= SEARCH_MAX_SOURCE_CHARACTERS)
    return [{ ...source, text, ...(projectionKey === undefined ? {} : { projectionKey }) }];
  const parts: SearchSourceInput[] = [];
  for (let start = 0; start < text.length;) {
    const end = partEnd(text, start);
    // The range is part of both identities, so a part's key still determines its text.
    const range = `${start}-${end}`;
    parts.push({
      ...source,
      sourceId: `${entry.conceptId}:${range}`,
      text: text.slice(start, end),
      ...(projectionKey === undefined ? {} : { projectionKey: `${projectionKey}:${range}` }),
    });
    start = end;
  }
  return parts;
}
