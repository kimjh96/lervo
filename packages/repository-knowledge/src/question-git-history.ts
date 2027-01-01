import type { AuthorHistory, KeptAuthorHistories } from "./document-author-history.js";
import { rememberedFirstParentChanges } from "./first-parent-changes.js";
import { askGitEachTime, KeptGitAnswers, type AskGit } from "./kept-git-answers.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { wholeHistoryStamp } from "./whole-history-stamp.js";

const CACHE = "question-answers";

/** What one document check asks Git beside its lint. */
export interface QuestionGitHistory {
  ask: AskGit;
  /** Who changed the documents a question is raised about, kept beside the other answers. */
  authors: KeptAuthorHistories | null;
  /** How many questions were answered that no earlier check had an answer to. */
  newlyAnswered: () => number;
}

/**
 * Runs the questions of one document check with what Git answered earlier ones, and keeps what it
 * answered this one, also when the check is cut (ADR-1206). As the lint's histories are (ADR-1058),
 * they are neither used nor written where a commit's name does not decide its history, and not
 * written when that could have changed meanwhile.
 */
export async function withKeptQuestionGit<T>(
  root: string,
  head: string,
  run: (git: QuestionGitHistory) => Promise<T>,
): Promise<T> {
  const before = await wholeHistoryStamp(root);
  if (before === null) return run({ ask: askGitEachTime, authors: null, newlyAnswered: () => 0 });
  const store = new PreparationCacheStore(root, Date.now);
  const kept = await KeptGitAnswers.at(
    head,
    await store.read(CACHE),
    rememberedFirstParentChanges(root),
  );
  let whole = false;
  try {
    const value = await run({
      ask: kept.ask,
      authors: authorsFrom(root, head, kept),
      newlyAnswered: () => kept.newlyAnswered,
    });
    whole = true;
    return value;
  } finally {
    if ((await wholeHistoryStamp(root)) === before)
      await settlingStoppedPreparation({ root, store }, () =>
        store.write([[CACHE, kept.snapshot(whole)]]),
      );
  }
}

/** The author histories of one commit as questions among the others. */
function authorsFrom(root: string, head: string, kept: KeptGitAnswers): KeptAuthorHistories {
  const question = (chunk: readonly string[]) => ({ asks: ["authors", chunk], paths: chunk });
  return {
    root,
    find: async (commit, chunk) =>
      commit === head ? ((kept.find(question(chunk))?.value as AuthorHistory) ?? null) : null,
    keep: (commit, chunk, history) => {
      if (commit === head) kept.keep(question(chunk), history);
    },
  };
}
