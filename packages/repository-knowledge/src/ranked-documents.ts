import { sha256 } from "./integrity.js";
import type { PreparedKnowledgeEntry } from "./query-evaluation.js";
import type { RepositoryKnowledgeRankerEntry } from "./types.js";

/**
 * The corpus as the ranker's documents: identity, labels, and search text, each with a
 * projection key that its search key, title, path, and labels determine, so the key is derived
 * without reading the search text. Current documents come first, so a ranker short of room leaves
 * historical ones out before them.
 */
export function rankedDocuments(
  entries: readonly PreparedKnowledgeEntry[],
): RepositoryKnowledgeRankerEntry[] {
  const kept = [
    ...entries.filter((entry) => !entry.historical),
    ...entries.filter((entry) => entry.historical),
  ];
  return kept.map((entry) => {
    const { title, path } = entry.hit;
    const labels = [
      entry.hit.ownership,
      entry.hit.assurance,
      entry.hit.freshness,
      ...(entry.historical ? ["historical"] : []),
    ];
    return {
      conceptId: entry.hit.conceptId,
      title,
      path,
      contentHash: entry.hit.contentHash,
      labels,
      text: entry.searchText,
      projectionKey: sha256(JSON.stringify([entry.searchKey, title, path, labels])),
    };
  });
}
