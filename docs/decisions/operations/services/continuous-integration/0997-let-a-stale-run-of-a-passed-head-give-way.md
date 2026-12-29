# ADR-0997: Let a stale run of a passed head give way

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decision 3; [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), decisions 3 and 7; [ADR-0971](0971-rerun-a-few-held-heads-at-a-time.md), decision 2; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Amended by: [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md), decision 5 (a held head that passed before waits to land instead of being rerun)
Related: [ADR-0783](0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), [ADR-0899](0899-never-rerun-a-held-head-beside-its-other-verification.md), `pli_e8846a5cf4285e654d8c9b3e`, `pli_b19ea2f684e7a345e8a4ec2e`, `pli_3a7f8eab5434e416b459fec5`

## Context

A Code quality run tests its head on the `main` its plan read. A push that lands after the plan and touches the head's paths holds the required check, so the pass of that run no longer admits the merge. The run still went on to its end, on its runners, and the rerun on the newer `main` waited for it.

Measured from GitHub's runs, jobs, and check runs between the merge of #2462 (2026-12-25T21:23:29Z) and 2026-12-26T09:10Z:

- **Most lost passes were stale before they passed.** Main overtook 62 of 91 passes, over 38 pull requests. 54 of the 62 were already stale when their run ended, and 50 went stale while it ran.
- **A run is longer than the gap between pushes.** Those runs took a median of 62 minutes and 94 at the 90th percentile. They ran on for a median of 35 minutes after going stale.
- **The time went to nothing for a head that had passed before.** 55 attempts went stale after their plan, and none had a failed job by then. 20 of them were of heads that had passed before: 952 of their 1,602 job minutes came after they went stale, and 19 of the 20 passed again. The other 35 were a head's first verdict: 2,407 of 3,281 job minutes.
- **What a merge cost.** Of 42 merged pull requests, 37 had a passing attempt. Per merged head that was a median of 1 pass, 2 at the 90th percentile, and 5 at most, and a median of 70 run minutes, 139 at the 90th percentile, and 384 at most. From the first pass to the merge took a median of 10 minutes and 180 at the 90th percentile.

## Decision

1. **The sweep cancels a run whose verdict cannot admit its head.** For a head whose newest open hold names a running run, it cancels that run when all of these hold:
   - the plan job succeeded before the hold's `main` commit landed, by that commit's committer date;
   - the head passed the required check before;
   - none of the run's jobs failed, timed out, or was cancelled;
   - its verification job has not started;
   - it is a `code-quality.yml` run. A base-change run answers for a new base and goes on.
2. **A head's first verdict always finishes.** Its author learns from it whether the change works, whatever `main` did meanwhile. A failed job is such a verdict too.
3. **The hold stays open and says why.** Before the cancel, the sweep writes into the hold which attempt gives way, as `<run id>/<attempt>`. No check is skipped and nothing is admitted: the head still needs a pass on the newer `main`.
4. **The settle step knows this cancel from a person's.** When its own attempt is the one an open hold names, it opens that hold again naming its run, without the line that marks a cancel, and asks for a sweep. ADR-0802 leaves a person's cancel to the schedule and reruns it once only; that stays. A later attempt is not taken for the one that gave way.
5. **The rerun keeps its turn.** The sweep reruns the head in ADR-0971's order. A run that was just cancelled does not count against `HELD_RERUN_LIMIT`, because its jobs are ending.
6. **What cannot be shown changes nothing.** The run goes on when its plan still runs, a time is missing, or the commit is dated after its own hold. When GitHub answers that the run has already ended (409), its own settle step has the hold. Any other refused call reports the head as `error`, and the sweep goes on to the next head.

## Consequences

- **Runners return sooner, and the rerun starts sooner.** In the measured period the rule would have stopped 20 attempts, a median of 31 minutes before their end. That is replayed from GitHub's records. The effect after the merge is not measured yet.
- **A head whose paths nearly every push touches still waits.** A run takes about an hour, and such a head needs an hour without a push that touches it. This decision removes the stale remainder, not the run's length.
- **A lost pass is not always waste.** One of the 20 stale attempts ended in a failure. The rerun tests the same change on the newer `main`, so it finds that failure if it is still there.
- **Runs older than this decision settle as before.** Their checkout has the older script, which reads the cancel as a person's. The hold stays open, and the scheduled sweep reruns the run once.
- **A push of an older commit is not noticed.** A commit whose date lies before the plan's end looks as if the plan could have read it. The run goes on, as it did before.
- **A refused cancel leaves the attempt named.** The hold is written before the cancel, so a cancel GitHub refuses leaves the name behind. If a person then cancels that same attempt, the settle step takes it for one that gave way and asks for a rerun at once, instead of leaving it to the schedule. Naming the attempt after the cancel would be worse: the settle step could run before the name was there. A later attempt is not affected.
- **A superseded success counts as passed.** A run that gave way to a base change ends its required check with success and without a verdict (ADR-0783). Decision 1 reads that as an earlier pass, so a head's first real verdict can be cancelled once `main` makes it stale. The rerun on the newer `main` still gives that verdict before anything merges.
- **A sweep makes more calls.** It makes one more for each held run it considers, and two for each one it cancels.

## Verification

- `scripts/quality/test/ci-main-moved-give-way.test.mjs` replays #2494's second attempt on 2026-12-26: its plan ended at 09:11:25Z, f379cc67d landed at 09:17:26Z, and the hold opened at 09:27:11Z. It covers each condition of decision 1, the order of naming and cancelling, a refused cancel, a run that has just ended, and the settle step after this cancel, after a person's, and on a later attempt.
- Thirteen conditions and values were each changed in the code in turn, and the tests failed every time.
- Not shown yet on GitHub: the passes, run minutes, and time to merge per merged head after this change. They are counted with the same scripts under `pli_e8846a5cf4285e654d8c9b3e`.
