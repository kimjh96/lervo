import { withAuthorHistoryReuse } from "./document-author-history.js";
import {
  gitDocumentStalenessPort,
  type DocumentStalenessGitPort,
} from "./document-staleness-git.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { StoredAuthorHistory } from "./stored-author-history.js";
import {
  settlingStoppedPreparation,
  type UnstoredPreparationReport,
} from "./stopped-preparation.js";
import { storedDocumentRevisions } from "./stored-document-revisions.js";
import type { UnstoredPreparationCache } from "./types.js";
import { wholeHistoryStamp } from "./whole-history-stamp.js";

/**
 * Runs one lint with the Git histories earlier lints kept, and keeps what this one read
 * (ADR-1058): who changed each document, and each document's latest change. Both are answers
 * about commits, so an edit that is not committed reads neither again.
 *
 * Kept histories are neither used nor written where a commit's name does not decide its history.
 * When that could have changed while the lint read, what it read is not written, and it is named.
 * A history that could not be written is recorded too when `unstoredTo` says so (ADR-0838).
 */
export async function withKeptGitHistory<T>(
  root: string,
  run: (stalenessGit: DocumentStalenessGitPort) => Promise<T>,
  unstoredTo: UnstoredPreparationReport = "result",
): Promise<{ value: T; unstoredHistories: UnstoredPreparationCache[] }> {
  const git = gitDocumentStalenessPort(root);
  const before = await wholeHistoryStamp(root);
  if (before === null) {
    const value = await withAuthorHistoryReuse(() => run(git), null);
    return { value, unstoredHistories: [] };
  }
  const store = new PreparationCacheStore(root, Date.now);
  const authors = new StoredAuthorHistory(root, await store.read("author-histories"));
  const revisions = storedDocumentRevisions({
    root,
    git,
    stored: await store.read("document-revisions"),
  });
  const value = await withAuthorHistoryReuse(() => run(revisions.git), authors);
  const learned = [
    ["author-histories", authors.snapshot()],
    ["document-revisions", revisions.snapshot()],
  ] as const;
  if ((await wholeHistoryStamp(root)) === before)
    return {
      value,
      unstoredHistories: await settlingStoppedPreparation({ root, store, unstoredTo }, () =>
        store.write(learned),
      ),
    };
  return {
    value,
    unstoredHistories: learned.flatMap(([cache, snapshot]) =>
      snapshot === null ? [] : [{ cache, code: "preparation_cache_history_moved" }],
    ),
  };
}
