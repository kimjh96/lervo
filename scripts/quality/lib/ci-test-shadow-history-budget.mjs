import { CI_TEST_SHARD_COUNT } from "./ci-test-shard-jobs.mjs";
import { spendableGitHubApi } from "./github-api-budget.mjs";

/**
 * The most requests one run of the window costs: its jobs, its artifacts, and `gh run download`,
 * which lists the run's artifacts and fetches each of its ledgers, one per test shard, and the index.
 */
const CI_TEST_HISTORY_REQUESTS_PER_RUN = 4 + CI_TEST_SHARD_COUNT;

/**
 * How many runs one shadow may read. Every run in progress may be loading a history too, and a
 * count read at the same moment by shadows that start together is shared, so each takes an equal
 * part of what the token holds above the release reserve. An unknown count allows none.
 */
export function affordableCiTestHistoryRuns({ budget, sharing }) {
  if (sharing === null) return 0;
  const share = spendableGitHubApi(budget) / Math.max(1, sharing);
  return Math.floor(share / CI_TEST_HISTORY_REQUESTS_PER_RUN);
}

/** Applies `task` to every item with at most `limit` in flight; results keep the input order. */
export async function mapBounded(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Guards a shadow's runs against what other work spends while they load. A run counted as not yet
 * started, and every other workflow, still spends meanwhile. On 2026-12-06 two shadows that each
 * passed the gate spent the token to its limit by 16:39Z, so release admission was refused at
 * 16:41Z (pli_f8c11f90). So the budget is read again before every `concurrency` runs start. What
 * the token lost since the previous reading is divided by the runs this shadow finished meanwhile,
 * and not by time: a batch whose first run finishes early ends an interval before the others
 * spend, and an estimate per interval then let the last batches spend into the reserve. Loading
 * goes on only while what is left above the reserve pays, at that cost per run, for three
 * batches: the runs in flight, the next batch, and one batch for the age of the reading. Loading
 * does not resume when the hour resets: the runs it skipped would be missing from a history called
 * complete. `run(task, skipped)` returns `skipped` for a run started after the budget stopped
 * paying.
 */
export function guardCiTestHistoryBudget({ budget, concurrency }) {
  const exposed = 3 * concurrency;
  let started = 0;
  let settled = 0;
  let settledThen = 0;
  let exhausted = false;
  let previous = null;
  const affordable = () => {
    if (!exhausted && started % concurrency === 0) {
      const now = budget();
      const lost = previous === null || now === null ? 0 : Math.max(0, previous - now.remaining);
      const perRun = Math.max(
        CI_TEST_HISTORY_REQUESTS_PER_RUN,
        lost / Math.max(1, settled - settledThen),
      );
      exhausted = spendableGitHubApi(now) < exposed * perRun;
      previous = now?.remaining ?? null;
      settledThen = settled;
    }
    started += 1;
    return !exhausted;
  };
  return {
    run: (task, skipped) => async (item) => {
      if (!affordable()) return skipped;
      try {
        return await task(item);
      } finally {
        settled += 1;
      }
    },
  };
}
