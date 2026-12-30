# ADR-1151: Judge a suite that failed in the background band once more outside it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0793](../../../execution/verification/0793-run-background-verification-suites-under-a-host-check-slot.md) (a suite may run twice under its slot), [ADR-1126](1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md) (decision 2: the refresh is no longer the only work of the resident that leaves the background band)
Related: [ADR-0920](../../semantics/0920-let-normalization-pass-a-batch-it-cannot-apply.md) (what a failed suite means for a batch), `pli_4c37d7ee`

## Context

From 2026-12-29T20:49Z the `flemo` repository's integration of 27 reviewed documents ended each time with `knowledge_verification_failed`. The suite's log of 2026-12-30 names 11 failed tests of 226. Every one had run out of time: ten at the test's own 5 seconds, one at its hook's 10. No assertion had failed. The run took 133 seconds; a run kept from two days before took 7.

launchd runs the resident as `Background`, and its suites inherit that band. The same tests on a copy of that repository, in a throwaway `Background` job, at a load of 32 to 48 on 10 cores:

| Start of the suite         | Passed | Seconds               |
| -------------------------- | ------ | --------------------- |
| Plain, as the resident     | 1 of 5 | 17, 39, 111, 127, 194 |
| `taskpolicy -a -c utility` | 2 of 5 | 12, 38, 40, 46, 118   |
| `taskpolicy -a`            | 3 of 3 | 2, 3, 3               |

Which tests failed differed from run to run. So the failure said how busy the Mac was, not that a source was wrong. It also kept itself alive. `flemo`'s task runner keeps the result of tests that passed, so the last 20 suites that passed, until 2026-12-28, took 2 to 22 seconds. Once the tests had to run anew, no run passed, and nothing was kept. `knowledge_verification_failed` waits for a source or Lervo change, so each release tried once and stopped again.

ADR-0793 met the same failure of the same repository and capped how many heavy checks run at once. The cap holds, but a suite in the background band gets next to no core at any number.

## Decision

1. **A suite still runs first where the resident runs.** Most runs pass there, and they take nothing from the owner's work.
2. **On macOS, a suite whose command failed or ran out of time there runs once more as an application does**, through `taskpolicy -a`, before any verdict. The second result stands, whatever it is. A failure in the band is no verdict, because a test's own time limit fails there without any fault in the sources.
3. **It is once.** A command that could not start, a program that was missing, a cancelled suite, and a cycle that was stopped are not tried again. Both runs hold the same check slot, on the same bytes: the runner refuses the second when the sources changed.
4. **The resident's log says so**, in one line that starts with `verification_judged_again`: the suite, the first failure's code, the content hash of its result, the verdict of the second run, and its seconds.

`packages/repository-knowledge-runtime/src/suite-outside-the-band.ts` holds the decision. `packages/node-work-admission/src/scheduling-band.ts` is the one place that knows how a program leaves the band, for this and for ADR-1126; its package gives it out through `packages/node-work-admission/src/index.ts`. `packages/verification/src/types.ts` lets a caller start a suite's commands through another call, and `packages/verification/src/command-executor.ts` does so and records the command as the suite declares it.

No event, state, or failure code is added. `knowledge_verification_failed` and `knowledge_verification_timed_out` now mean that the suite failed outside the band too.

## Rejected alternatives

- **Run every suite outside the band.** An application goes before a command of the owner's shell. Only a suite that failed needs that.
- **Utility priority, as for the health refresh.** It passed 2 of 5.
- **Fewer test workers.** With two workers instead of ten, plain runs passed 3 of 3 in 10 to 116 seconds, at a load that had fallen to 25 to 34. Each test runner has its own setting for that, and the suite belongs to the repository's owner.
- **Try the failed suite again in the band.** Four of five failed.
- **Take a failure for a pass when only time ran out.** Lervo reports no check as done that did not finish.

## Consequences

- A suite that fails twice costs its second run. `flemo` ran 4 to 24 suites a day from 2026-12-23 to 12-28, of which 3 of 72 failed. The other repositories on that Mac verify with a lint.
- While it runs again, the suite competes with the owner's own programs. Here that was 2 to 3 seconds for the tests alone and 22 for the whole suite. A suite with more to compute competes for longer, up to its command's own time limit, and nothing else bounds it.
- A cycle that a person starts from a shell is not in the band, and a failed suite runs twice there without need.

## Verification

- `packages/repository-knowledge-runtime/test/suite-outside-the-band.test.ts`: which results are judged again, that the second stands, that there is no third, and the line of the log.
- `packages/repository-knowledge-runtime/test/verification-check-slot.test.ts`: both runs under one slot.
- `packages/verification/test/verification.test.ts`: a command started through another call is recorded as it was declared.
- `packages/node-work-admission/test/scheduling-band.test.ts`: the call for each band and platform.
- The whole suite of that repository, on a copy with nothing kept, through `runConvergenceVerificationSuite` in a `Background` job at a load of 23 to 45: it failed in the band, and passed 22 seconds after it was started again. Both runs took 158 seconds.
- Not shown yet: the installed product. `flemo`'s 27 documents have to leave the queue there, or each has to show why it stays.
