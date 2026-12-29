// The check inputs that are lists with one entry per path, and which paths a push to `main`
// or an open pull request changed the entries of (ADR-0889). Each list's own module compares its two
// texts; this one only reads them.
import { BudgetSpentError } from "./ci-github-rest.mjs";
import { sharedInput } from "./ci-main-reach.mjs";
import { textAt } from "./ci-revision-text.mjs";
import { CODE_CONVENTION_REVIEWS, changedReviewPaths } from "./code-convention-reviews.mjs";
import { PRETTIER_IGNORE, changedFrozenPaths } from "./frozen-format-list.mjs";
import {
  FUNCTION_LENGTH_BASELINE,
  changedFunctionLengthPaths,
} from "./function-length-baseline.mjs";
import { IDLE_TIMER_ALLOWLIST, changedIdleTimerPaths } from "./idle-timer-allowlist.mjs";

/** Each list file with its comparison: the paths whose entries differ, or null for any other change. */
const LIST_INPUTS = new Map([
  [PRETTIER_IGNORE, changedFrozenPaths],
  [FUNCTION_LENGTH_BASELINE, changedFunctionLengthPaths],
  [IDLE_TIMER_ALLOWLIST, changedIdleTimerPaths],
  [CODE_CONVENTION_REVIEWS, changedReviewPaths],
]);

/**
 * The list files among `changed` whose change between `before` and `after` is only to entries, each
 * with the paths those entries name. A list that changed otherwise or cannot be read is left out,
 * so it still selects as any other file: every pull request for a shared input, and otherwise the
 * ones that changed it too. Nothing is read when another shared input changed.
 */
export async function changedListEntries({ api, repository, before, after, changed, log }) {
  const named = new Map();
  if (changed === null || changed.some((path) => sharedInput(path) && !LIST_INPUTS.has(path)))
    return named;
  for (const path of changed.filter((candidate) => LIST_INPUTS.has(candidate))) {
    try {
      const paths = LIST_INPUTS.get(path)(
        await textAt(api, repository, path, before),
        await textAt(api, repository, path, after),
      );
      if (paths !== null) named.set(path, paths);
      else log(`${path} changed beyond its entries; it selects as a whole file`);
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(
        `What changed in ${path} could not be read (${error.message}); it selects as a whole file`,
      );
    }
  }
  return named;
}

/**
 * For each list in `listed` that a pull request also changed, the paths whose entries it changed
 * between its merge base with `main` and its head. A list it changed beyond its entries, or one that
 * cannot be read, is left out, so it still counts as a path both sides changed.
 */
export async function pullRequestListEntries({
  api,
  repository,
  listed,
  pullRequest: { number, head, files, mergeBase },
  log,
}) {
  const entries = new Map();
  for (const path of (files ?? []).filter((candidate) => listed.has(candidate))) {
    try {
      const paths = LIST_INPUTS.get(path)(
        await textAt(api, repository, path, mergeBase),
        await textAt(api, repository, path, head),
      );
      if (paths !== null) entries.set(path, paths);
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(`What #${number} changed in ${path} could not be read (${error.message}); holding it`);
    }
  }
  return entries;
}
