# ADR-1142: Repeat tests on CI only while few checks wait

Status: `accepted`
Decision date: 2026-12-30
Related: `pli_d67e1d820907b6e2b3c7a64b`, `pli_69cd2f65860c5aa5e3718f95`; [ADR-0718](../continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md)

## Context

macOS keeps file events in memory and after enough of them never frees any again. Tests are the largest known cause of those events on the owner's Mac. In the day to 2026-12-30 21:35 KST, 54% of the test time agents spent there went to repetitions: loops, several runs in one command, and scripts that look for a flaky failure or try a planted fault. That is 673 commands and at most 1,833 minutes, builds and waiting included.

CI could run them, but its runners are full. The account may use 20 at once. Of 2026-12-28T19:00Z to 2026-12-29T19:00Z, some check waited for a runner in 91% of the time, and in the six hours before 13:40Z on 2026-12-30 always. GitHub offers no priority between queued jobs. A macOS job even starts before the Linux jobs that wait: 18 of 23 that day started while at least three waited, after 1.1 minutes at the median. It appears to count toward the 20, because about one Linux job fewer ran beside it.

The day was replayed with repetitions of 10 minutes added, one at a time. The model gives jobs a runner in the order they came:

| Repetitions a day, and when one may start | Passed Code quality run, median | Wait of a repetition, median | Not started within 4 hours |
| ----------------------------------------- | ------------------------------- | ---------------------------- | -------------------------- |
| None                                      | 40.5 min                        |                              |                            |
| 100, always                               | 51.4 min                        | 6 min                        | 0 of 99                    |
| 100, while at most 10 checks wait         | 46.8 min                        | 175 min                      | 25 of 99                   |
| 100, while none waits                     | 42.0 min                        | 221 min                      | 51 of 99                   |
| 40, while at most 10 checks wait          | 44.3 min                        | 19 min                       | 0 of 40                    |

## Decision

1. **`scripts/quality/repeat-tests.mjs` repeats named test files on CI.** It sends the checkout as it is: the newest pushed commit and the difference to the files now. The difference is an input of the run and is never pushed, so a planted fault needs no commit. The answer gives each repetition's outcome, and each failure's test, message, and the repetitions it came in. A repetition passes only when every named file ran a test; a file that ran none, such as one that needs an environment variable, is named, and the command ends with 2. So does every end without a result.
2. **The request holds back, since GitHub cannot.** It starts only while no other repetition runs and at most 10 Linux jobs wait for a runner. It looks every two minutes, says why it waits, and names how long the newest requests waited. After four hours, or `--within`, it ends as `repeat_not_started`. While the login of `gh` has fewer than 2,000 calls left in its hour, it waits without spending one.
3. **One at a time, for at most 10 minutes of tests.** The workflow's concurrency group holds this even when two requests start together, and drops none. What the limit cuts off is said as not run, and the command then ends with 2, not 0.
4. **It runs on macOS,** the system the repetitions ran on before, so a failure that depends on it can still appear. The answer names the system, which the runner itself reports.
5. **Nothing stops a repetition on the Mac.** One run of a changed file and one run of a group stay there. The guide says when to use CI.
6. **A trial of removable parts takes the same turn.** `scripts/quality/untried-parts.mjs` asks this workflow by default ([ADR-1090](../../../foundation/1090-try-every-removable-part-of-a-change-before-its-review.md)). It counts as one of the requests that run one at a time, tries parts for at most 20 minutes, and waits 60 minutes for its turn unless `--within` says otherwise.

Not taken: starting always, for the 11 minutes it adds to a check; starting only when nothing waits, because half of 100 would not start within four hours; a self-hosted runner, which would be this Mac again.

## Consequences

- **A check can wait longer.** The model says 4 to 6 minutes on a full day, and it is a model. The work record compares a day before and after. When the median passed Code quality run is more than 7 minutes longer than on the day before, beside a similar number of runs, the limit goes from 10 waiting checks to 0.
- **On a full day a repetition can wait for hours, and with 100 a day one in four would not start.** Its agent knows that from the output and can run it as a Lervo wait. Trials add to this. In the day to 2026-12-30T23:30Z at most 10 checks waited in 2.1 of 24 hours, which holds about 16 trials of 8 minutes, and 96 were run. On 2026-12-31 at 12:52 KST, with 10 pull requests open, none waited. So how many trials CI takes depends on how many pull requests are open, and the rest run with `--here`.
- **A request that ends early leaves its run.** It holds the runner for 25 minutes at most, and a trial for 45.
- **The order between requests is not kept.** Whichever looks first after the last one ended starts.
- **API calls.** A look took 11 calls while 38 jobs waited, so a waiting request spends about 330 an hour of the 5,000 of the login of `gh`, which landings and all agents share. Fifteen requests at once would spend them all, so each stops looking below 2,000 and says so. While another repetition runs, a look takes one.
- **The runs and their inputs are public,** as the repository is. Untracked files other than the named tests are not sent, and the command names them.
- **Failures that need Linux are not looked for.** One request is recorded: on 2026-12-31, 16 passes on macOS ([run 52881896429](https://github.com/kimjh96/lervo/actions/runs/52881896429)) were reported as passes on Linux for a test that fails only there (`pli_520f3cc2295e4bb5f95780f2`, `pli_bb90c62a411389ca82da7fb5`). The cause was that the answer said only "CI", so the answer now names the system. A choice of system is not added for one request: a Linux repetition takes a runner of the kind that checks wait for, and the Tests job runs each changed test file on Linux once a run. A second failure that only repetitions on Linux can show reopens this.
- **Rollback.** Delete the workflow and the command, and make `--here` the only way of `untried-parts.mjs`. Nothing else reads them.

## Verification

- `scripts/quality/test/repeat-tests-change.test.mjs`: commits not pushed, a planted fault, and a new test file arrive in another checkout; the asking checkout stays as it was.
- `scripts/quality/test/repeat-tests-request.test.mjs`: the turn, the words while waiting, each way to end without a result, and the workflow against the command.
- `scripts/quality/test/repeat-tests-result.test.mjs`: a repetition that proves nothing does not pass, also when only one of its files ran no test, and the time limit.
- [Run 52764314502](https://github.com/kimjh96/lervo/actions/runs/52764314502), 2026-12-30: the job once on GitHub, started from a throwaway branch with a planted fault in the difference. It waited 5.7 minutes for its runner and took 1.1 minutes for 8 repetitions; 5 passed and 3 failed, with the test and its message. The command itself starts a run only once the workflow is on `main`.
