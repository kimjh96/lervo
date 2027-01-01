import { withAuthorHistoryReuse } from "./document-author-history.js";
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import { firstParent, rememberedFirstParentChanges } from "./first-parent-changes.js";
import { KeptStalenessJudgments, type JudgedStalenessGit } from "./kept-staleness-judgments.js";
import { queryPreparationBuild } from "./preparation-build.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { StoredAuthorHistory } from "./stored-author-history.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { storedDocumentRevisions } from "./stored-document-revisions.js";
import type { UnstoredPreparationCache } from "./types.js";
import { wholeHistoryStamp } from "./whole-history-stamp.js";

/**
 * Runs one lint with the Git histories earlier lints kept, and keeps what this one read
 * (ADR-1058): who changed each document, each document's latest change, and whether each was stale
 * by them (ADR-1175). All are answers about commits, so an edit that is not committed asks again
 * only about the documents it changed, and a commit only about what its files are tied to.
 *
 * Kept histories are neither used nor written where a commit's name does not decide its history.
 * When that could have changed while the lint read, what it read is not written, and it is named.
 */
export async function withKeptGitHistory<T>(
  root: string,
  run: (stalenessGit: JudgedStalenessGit) => Promise<T>,
): Promise<{ value: T; unstoredHistories: UnstoredPreparationCache[] }> {
  const git = gitDocumentStalenessPort(root);
  const before = await wholeHistoryStamp(root);
  if (before === null) {
    const value = await withAuthorHistoryReuse(() => run(git), null);
    return { value, unstoredHistories: [] };
  }
  const store = new PreparationCacheStore(root, Date.now);
  const changesSince = rememberedFirstParentChanges(root);
  const authors = new StoredAuthorHistory(root, await store.read("author-histories"), changesSince);
  const revisions = storedDocumentRevisions({
    changesSince,
    git,
    parentOf: (commit) => firstParent(root, commit),
    stored: await store.read("document-revisions"),
  });
  const judgments = new KeptStalenessJudgments(
    await store.read("staleness-judgments"),
    await queryPreparationBuild(),
    changesSince,
  );
  const value = await withAuthorHistoryReuse(() => run({ ...revisions.git, judgments }), authors);
  const learned = [
    ["author-histories", authors.snapshot()],
    ["document-revisions", revisions.snapshot()],
    ["staleness-judgments", judgments.snapshot()],
  ] as const;
  if ((await wholeHistoryStamp(root)) === before)
    return {
      value,
      unstoredHistories: await settlingStoppedPreparation({ root, store }, () =>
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
