import { withAuthorHistoryReuse } from "./document-author-history.js";
import {
  gitDocumentStalenessPort,
  type DocumentStalenessGitPort,
} from "./document-staleness-git.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { StoredAuthorHistory } from "./stored-author-history.js";
import { storedDocumentRevisions } from "./stored-document-revisions.js";
import type { UnstoredPreparationCache } from "./types.js";

/**
 * Runs one lint with the Git histories earlier lints kept, and keeps what this one read
 * (ADR-1058): who changed each document, and each document's latest change. Both are answers
 * about commits, so an edit that is not committed reads neither again.
 */
export async function withKeptGitHistory<T>(
  root: string,
  run: (stalenessGit: DocumentStalenessGitPort) => Promise<T>,
): Promise<{ value: T; unstoredHistories: UnstoredPreparationCache[] }> {
  const store = new PreparationCacheStore(root, Date.now);
  const authors = await StoredAuthorHistory.open(root, () => store.read("author-histories"));
  const revisions = storedDocumentRevisions({
    root,
    git: gitDocumentStalenessPort(root),
    stored: await store.read("document-revisions"),
  });
  const value = await withAuthorHistoryReuse(() => run(revisions.git), authors);
  return {
    value,
    unstoredHistories: await store.write([
      ["author-histories", authors?.snapshot()],
      ["document-revisions", revisions.snapshot()],
    ]),
  };
}
