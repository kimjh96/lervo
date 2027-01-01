// One sweep of the function shadow (ADR-1183, step 3): it finds what failed, its jobs run those
// files again, and then it marks them. It reads GitHub with a read-only token and decides nothing.
import { createFailureFinder } from "./ci-proof-failures.mjs";
import { joinTries } from "./ci-proof-marks.mjs";
import { treesToTry } from "./ci-proof-tries.mjs";
import { VERDICT, markFailure, settleFailure } from "./ci-proof-verdict.mjs";

const DAY_MS = 86_400_000;
/** How far back a sweep lists runs: for a failure it has not read, and for a repair. */
export const WINDOW_MS = 4 * DAY_MS;
/** As long as GitHub keeps the state that one sweep leaves for the next. */
const KEPT_MS = 90 * DAY_MS;

const FINAL = new Set([VERDICT.repaired, VERDICT.unsteady, VERDICT.unknown]);
const runKey = (run) => `${run.id}.${run.run_attempt}`;

/**
 * Adds the failures that no sweep has read to `state`, and answers the trees to run. `budget()`
 * answers whether GitHub may still be asked; a sweep that has to stop says so and the next goes on.
 */
export async function findFailures({ state, runs, ledgers, git, budget, now }) {
  const finder = createFailureFinder({ runs, ledgers, git });
  const notes = [];
  const unread = finder.failedRuns().filter((run) => state.read[runKey(run)] === undefined);
  let left = unread.length;
  let withoutLedger = 0;
  for (const run of unread) {
    if (!(await budget())) {
      notes.push(`github_budget_spent: ${left} failed runs wait for the next sweep.`);
      break;
    }
    const found = await finder.failuresOf(run);
    if (found === null) withoutLedger += 1;
    state.failures.push(...(found ?? []));
    state.read[runKey(run)] = run.created_at;
    left -= 1;
  }
  if (withoutLedger > 0)
    notes.push(
      `ci_proof_ledger_missing: ${withoutLedger} failed runs left no ledger that names its tree, so a failed test in them is not counted.`,
    );
  for (const entry of state.failures)
    if (entry.repair === undefined && !FINAL.has(entry.verdict) && (await budget())) {
      const repair = await finder.repairOf(entry);
      if (repair !== null) entry.repair = repair;
    }
  forgetOld(state, now);
  const { asked, trees } = treesToTry(state.failures);
  for (const entry of state.failures)
    if (asked.includes(entry.id)) entry.asked = (entry.asked ?? 0) + 1;
  return { trees, notes };
}

function forgetOld(state, now) {
  const recent = (at) => now - Date.parse(at) < KEPT_MS;
  state.failures = state.failures.filter(({ at }) => recent(at));
  state.read = Object.fromEntries(Object.entries(state.read).filter(([, at]) => recent(at)));
}

/** The verdict on `entry`, or what a person settled, and its mark; none before its trees ran. */
function judge(entry, { settled, now }) {
  const { verdict: _verdict, reason: _reason, ...known } = entry;
  if (known.unknown !== undefined)
    return { ...known, verdict: VERDICT.unknown, reason: known.unknown, mark: markFailure(known) };
  if (known.failed === undefined) return known;
  const said = settled[known.id];
  const verdict =
    said === undefined
      ? settleFailure({
          failures: known.failures,
          failed: known.failed,
          passed: known.passes.map(({ outcomes }) => outcomes),
          repair: known.repair ?? null,
          waits: now - Date.parse(known.at) < WINDOW_MS,
        })
      : { verdict: said.verdict, reason: said.why };
  return { ...known, ...verdict, mark: markFailure(known) };
}

/** Joins the tries with `state` and judges each failure that is not settled for good. */
export function judgeFailures({ state, tries, settled, root, entries, builders, now }) {
  state.failures = state.failures.map((entry) => {
    const waits = entry.failed === undefined && entry.unknown === undefined && entry.asked > 0;
    const joined = waits ? joinTries({ entry, tries, root, entries, builders }) : entry;
    return FINAL.has(joined.verdict) && settled[joined.id] === undefined
      ? joined
      : judge(joined, { settled, now });
  });
}
