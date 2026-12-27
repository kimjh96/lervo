// The shared inputs that are lists with one entry per path, and which paths a push to `main`
// or an open pull request changed the entries of (ADR-0889). Each list's own module compares its two
// texts; this one only reads them.
import { BudgetSpentError } from "./ci-github-rest.mjs";
import { sharedInput } from "./ci-main-moved.mjs";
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
]);

async function textAt(api, repository, path, revision) {
  const file = await api(`repos/${repository}/contents/${path}?ref=${revision}`);
  // GitHub answers a file over 1 MB with no content and the encoding `none`.
  if (file?.encoding !== "base64" || typeof file.content !== "string")
    throw new Error(`no content in GitHub's answer (encoding ${file?.encoding})`);
  return Buffer.from(file.content, "base64").toString("utf8");
}

/**
 * The list files among `changed` whose change between `before` and `after` is only to entries, each
 * with the paths those entries name. A list that changed otherwise or cannot be read is left out,
 * so it still selects every pull request. Nothing is read when another shared input changed.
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
      else log(`${path} changed beyond its entries; holding all`);
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(`What changed in ${path} could not be read (${error.message}); holding all`);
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
