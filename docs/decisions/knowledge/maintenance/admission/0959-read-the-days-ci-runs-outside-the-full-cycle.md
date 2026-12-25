# ADR-0959: Read the day's CI runs outside the full cycle

Status: `proposed`
Decision date: 2026-12-25
Amends: [ADR-0785](../../store/0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md) (when the resident reads the runs a rule's `ci` point names, what a failed read does, the bound of 1000 runs)
Related: [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (how a holder gives way), [ADR-0855](../../store/0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md) (the report's read of the store), [cycle cost observation](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/cycle-cost.md)

## Context

One full cycle runs on the Mac at a time, and every other repository waits for it. On 2026-12-25 one cycle of this repository held that slot for 9,098 seconds, from 00:37:16Z to 03:08:52Z, on installed CLI 0.105.18. The 132 cycles before it took 306 seconds at the median and 2,090 at most. Seven repositories waited.

The cycle's own cost line names where the time went. The largest step was `rule_report`, 2,843 seconds: once a day it asked GitHub for the jobs of every workflow run of two days, one request after another, before it wrote the daily owner rule report. The day needed 1,894 runs. The step had grown with the runs:

| Report day | Runs to read | `rule_report` |
| ---------- | ------------ | ------------- |
| 2026-12-21 | 507          | 1,170 s       |
| 2026-12-22 | 1,034        | 1,697 s       |
| 2026-12-23 | 1,809        | 1,868 s       |
| 2026-12-24 | 1,894        | 2,843 s       |

The whole cycle used 796 seconds of CPU, so most of it was waiting. Two more defects made the read worth little:

- It kept nothing until every request had succeeded. The reports of 2026-12-22, 2026-12-23 and 2026-12-24 all say `unreadable: GitHub could not be read through gh`, so three of those cycles paid for the whole read and lost it, and the reason did not say which failure it was.
- Its guard against a list GitHub cuts off never fired. GitHub's listing ends at 1,000 runs without an error: `code-quality.yml` had 1,163 runs from 2026-12-20 to 2026-12-24 and a full listing returned 1,000, while the guard looked for more than 1,000.

This decision removes that one step's waiting from the slot. It does not bound the slot: discovery took 2,741 seconds of the same cycle and agent memory 1,382. Showing who holds the slot and bounding one hold are separate changes that follow it.

## Decision

- **The read leaves the cycle.** The resident reads the day's runs beside its full cycles and without host-wide admission. It asks GitHub one question at a time and writes only its own record of the answers. It starts once the previous UTC day's report may be written, 10 minutes after the day ends, and also when the resident starts, since the first cycle may itself wait for the slot. A repository whose knowledge work is held reads nothing.
- **Each run is kept as it is read.** A run goes to `.lervo/state/knowledge/rule-ci-runs/<creation date>.jsonl` with its attempt, whether it ended, and its jobs that ended in success or failure. A reading lists each workflow's runs again and asks for the jobs only of a run that is not kept, had not ended, or has a newer attempt. The next day's report needs half of the same runs, so they are asked for once.
- **A list is complete or refused.** A window that reports more than 1,000 runs is halved until each part is listed whole. A part that still does not give as many runs as it reports is the failure `forge_incomplete`.
- **The cycle only counts.** The report step takes the kept runs and records the results as ADR-0785 defines them. While the reading has not ended, the step answers `waiting_for_ci` before it reads the store, and no report is written. The end of a reading is an input of the change fence and starts the cycle that writes the report.
- **A failure keeps its reason.** Every unknown is `<code>: <reason>` with a fixed code, and never GitHub's or `gh`'s own words. A failed reading is tried again after 1 minute and then at growing waits of at most 1 hour, over the runs already kept. It gives up, with its last code, after both 8 failures and 2 hours in which the day did not move on; the count keeps a Mac that slept from giving up as it wakes. The day moves on when a run is read that is new, was run again, or has ended since it was last read. A run that still has not ended is asked about at every reading, so reading it again is no progress, and it adds no line to the day's file while its jobs stand as they did.
- **A report is not lost to a reading.** The report stops waiting 23 hours after the day's end, one hour before the next day's report takes its place. The last try of a failing reading falls on that moment. If it fails, the reading ends there with that failure's code, which starts the cycle that writes the report by itself, even in a repository where nothing else changes. A cycle that runs after that moment while a reading is still under way writes the `ci` counts unknown with `ci_read_unfinished`.
- **Lost files are not zero.** The end of a reading names how many runs it listed. When fewer are on disk, the counts are unknown with `ci_runs_unkept`.

## Alternatives

- **Read in parallel inside the cycle.** It shortens the hold but keeps it proportional to the day's runs, and spends more of the owner's request limit at once.
- **Bound the read inside the cycle and go on in the next one.** Every other repository would still wait for GitHub's answers, in more and shorter pieces.
- **Read only failed runs.** A rule's `kept` count needs the successful ones, and a run's own conclusion does not say which job failed.

## Consequences

- The report appears later than before by the time the reading takes, and no repository waits meanwhile.
- The reading's requests are as many as before on the first day. GitHub allows 5,000 requests an hour, and one request at a time stays below that.
- The record holds two days of runs, one line per reading of a run, and has no size limit of its own.
- The agent memory step still reads failed checks from GitHub inside the slot, at most four pull request heads per cycle, 1 to 24 seconds each. That belongs to the bound on one hold.
- A Mac that sleeps from 23 to 24 hours after the day's end still loses that day's report, and so does a reading whose end cannot be written to disk, unless another change starts a cycle in that hour.
- The slot time of an installed day before and after is not measured here. It is the completion criterion of the work this decision belongs to.

## Verification

Measured on 2026-12-25 with this repository's report for 2026-12-24. The real answers of GitHub were read from a worktree build into a folder of its own, at a load of 12 to 39.

| What                                | Before, installed 0.105.18             | After, worktree build                                                      |
| ----------------------------------- | -------------------------------------- | -------------------------------------------------------------------------- |
| The report's step inside the slot   | 2,843 s for 1,894 runs                 | 0.30 s at first, then 0.12 s and 0.26 s, for 851 results                   |
| The first reading outside the slot  | none                                   | 2,636 s, 5.1 s of it CPU; 1,902 requests, 1,894 runs kept, none unresolved |
| A second reading with the runs kept | none; every report read all runs again | 46 s; 9 requests, 1 new run                                                |

The first reading of a day is not faster. It no longer holds the slot, and what it read is kept. The before figure is one cycle, and the slot's times over a day in the installed build are not measured yet.

- `packages/repository-knowledge-runtime/test/owner-rule-ci-forge.test.ts`: the `gh` arguments, a window over 1,000 halved, and a list that is not whole refused.
- `packages/repository-knowledge-runtime/test/owner-rule-ci-reading.test.ts`: only new, unended and rerun runs asked again, a reading that goes on after a failure, what counts as moving on, an unended run beside a run that always fails, and when it gives up.
- `packages/repository-knowledge-runtime/test/resident-ci-reading.test.ts` and `packages/repository-knowledge-runtime/test/loop-ci-reading.test.ts`: when a reading is armed, retried and held, that its end 23 hours after the day wakes the cycle with nothing else to do, and that it runs while the full cycle waits for its slot.
- `packages/repository-knowledge-runtime/test/owner-rule-ci-results.test.ts` and `packages/repository-knowledge-runtime/test/owner-rule-day-report.test.ts`: results counted from kept runs alone, the wait before the store is read, and each unknown with its code.
- `packages/repository-knowledge-runtime/test/source-fingerprint.test.ts`: the end of a reading changes the fence; a failure that will be retried does not.
- `apps/cli/test/no-forge.test.ts`: `packages/repository-knowledge-runtime/src/owner-rule-ci-forge.ts` is the only module of the daily report that asks GitHub.

The parts are `packages/repository-knowledge-runtime/src/owner-rule-ci-forge.ts` (what GitHub is asked), `packages/repository-knowledge-runtime/src/check-forge-error.ts` (its failure codes, shared with `packages/repository-knowledge-runtime/src/check-forge.ts`), `packages/repository-knowledge-runtime/src/owner-rule-ci-runs.ts` (the kept runs), `packages/repository-knowledge-runtime/src/owner-rule-ci-reading.ts` (one reading), `packages/repository-knowledge-runtime/src/resident-ci-reading.ts` (when the resident reads), `packages/repository-knowledge-runtime/src/resident-beside-cycles.ts` (what runs beside cycles), `packages/repository-knowledge-runtime/src/owner-rule-ci-results.ts` (the count) and `packages/repository-knowledge-runtime/src/owner-rule-ci-unread.ts` (why a count is unknown).
