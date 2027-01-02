# Test and check times

Status: `active`
As of: 2027-01-02

A watch names test files, the suite, and jobs that take longer than they did, with the pull requests that came with it. [ADR-1224](../decisions/operations/services/check-times/1224-notice-growing-test-and-check-times-and-name-their-cause.md) says why. **No check, landing, or release waits for it.**

## The sweep

`.github/workflows/ci-time-watch.yml` runs every six hours and by hand, on `main`. `scripts/quality/ci-time-watch.mjs sweep` reads the whole runs of `main` and the jobs of landings and `main` since the last sweep. It leaves the artifact `lervo-ci-time-watch` for 90 days: `report.md` for people, `state.json` for the next sweep.

The times of a file come from the test input ledgers of the run (ADR-0565). Each is divided by the run's pace, the median ratio of its files to their usual times.

| Finding                 | Named when                                                                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci_time_slowed_file`   | All of a file's newest four times are 1.4 times its level and four seconds over it. The level is the least that the upper quartile of up to twelve runs was since the file was last named                        |
| `ci_time_slow_new_file` | A new test file takes 30 seconds or more in two runs in a row. It is new until it has five times before the newest four                                                                                          |
| `ci_time_suite`         | The median of the newest four sums of all files is 1.1 times the least it was since it was last named                                                                                                            |
| `ci_time_pace`          | The newest four runs are all 1.15 times slower for every file. This is the machine, the tools, or a shared set-up; the times do not tell which.                                                                  |
| `ci_time_slower_job`    | The lower quartile of a job's newest 20 times is 1.15 times the least its median was, and a minute over it, with the speed of its machines taken out. Shards count as one job, by the longest.                   |
| `ci_time_slow_machine`  | A job was over that limit only by the speed of its machines in 40 runs in a row, about a day. This is the machine, or something that all its steps share, such as a larger repository. No pull request is named. |
| `ci_time_runner_wait`   | The median wait for a runner over the newest 60 runs is five minutes or more. No test is slower then; more runs ask for the same runners. Once, until it is over.                                                |

One job runs on one machine, so **the steps of a job tell a slow machine from more work.** Steps of five seconds or more that followed the longest step from run to run before the newest 20 (a correlation of 0.6 or more) share its machine. The median of how much longer they take is taken out of the job's mean. Where no step follows, as in the jobs of the app and the tests, the finding says that a slow machine can be the cause. A job in which no step took 15 seconds only used a stored result, and is in no comparison.

The limits are named values in `scripts/quality/lib/ci-time-rules.mjs` and `scripts/quality/lib/ci-time-jobs.mjs`. For files and jobs, `scripts/quality/lib/ci-time-change.mjs` says between which runs the time rose, with one more run on either side; pull requests are looked for only there. Change one only with a replay of real runs, in their order and shuffled, and write both counts.

| How a pull request is tied to it                         | Meaning                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `changed the test`                                       | It changed the test file, and came in where the time rose                  |
| `changed a file it reads`                                | The run's ledger names a file that it changed                              |
| `its test files take longer`                             | The suite's growth in the files it added or changed last, with the seconds |
| `changed what every test runs with`                      | It changed a manifest, a workflow, or the CI checks                        |
| `changed what the job runs, where its time changed most` | The same for one job, or the app for an ADE job                            |
| `came in between`, `came in where its time changed most` | Only the time ties it to the growth. It is a place to look, not a cause.   |
| `Cause unknown`                                          | No merged pull request could be tied to it                                 |

| Note of a sweep           | Meaning                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ci_time_watch_started`   | No earlier state was found, so it starts here. Files need nine whole runs before they compare                             |
| `github_budget_spent`     | It keeps 400 hourly requests for the checks and releases, and the next sweep reads the rest                               |
| `ci_time_ledgers_missing` | A whole run left no complete set of file times, so it is in no comparison                                                 |
| `ci_time_commit_gone`     | GitHub no longer has the commit of a landing, so its jobs are in no comparison                                            |
| `ci_time_run_left_out`    | A whole run ended after a newer one was read, or left no times, so it is in no comparison. Said once                      |
| `ci_time_slow_machine`    | The same, in fewer runs in a row: nothing is named yet. Said in each report while it lasts, also when no new run was read |

`scripts/quality/lib/ci-time-sweep.mjs` is one sweep, over the ports of `scripts/quality/lib/ci-time-github.mjs`. `scripts/quality/lib/ci-time-state.mjs` holds what it keeps, `scripts/quality/lib/ci-time-causes.mjs` ties pull requests to a finding, `scripts/quality/lib/ci-time-text.mjs` words it, and `scripts/quality/lib/ci-time-await.mjs` waits for it. `scripts/quality/lib/ci-ended-runs.mjs` lists the ended runs of a workflow and says when they are more than it may read (`ci_ended_runs_too_many`), and `scripts/quality/lib/ci-git-commits.mjs` brings a commit that the checkout does not have yet.

A failure of Git or GitHub ends the sweep as failed, and so does a state of another contract (`ci_time_watch_contract`). The next one starts from the last state that was published.

## What it misses

Slowdowns were put into the 46 whole runs of 2026-12-25 to 2027-01-01, in 65 files of 15 seconds or more, at four places each:

| The file takes      | Named      | The named commits hold the change   |
| ------------------- | ---------- | ----------------------------------- |
| 1.5 times as long   | 102 of 260 | 71 of 102                           |
| 1.7 times as long   | 189 of 260 | 162 of 189                          |
| twice as long       | 244 of 260 | 231 of 244                          |
| three times as long | 260 of 260 | 258 of 260                          |
| 1% longer each run  | 12 of 65   | Not counted: there is no one change |
| 2% longer each run  | 52 of 65   | Not counted                         |
| 3% longer each run  | 64 of 65   | Not counted                         |

- The named commits span three to four runs in half of the cases, and up to 13 in nine of ten.
- **Where the commits miss the change, the named pull request can be the wrong one.** A finding shows its commits, so the agent who gets it can look beside them.
- Shuffled orders of the same runs, in which nothing can have grown, gave 52 alarms for files in 100 weeks. At a ratio of 1.3, a trial of the same rule gave 45 in 50.
- **A change that makes every step of a job longer alike is named late and without its pull request.** With every step of ESLint and Prettier 1.5 or 3 times as long, `ci_time_slow_machine` was named in 100 of 100 trials each, after about 50 runs. In the real week the longest such stretch was 18 runs, read from 71 starts, every fifth run, and nothing was named for it.
- ESLint and Prettier was tried with real runs, 100 times each. With only the slowest machines of the week after a point, which made the job 34% longer, it was named 13 times though nothing had grown. With one step made longer on the usual machines, it was named 100 times at 1.5 times as long, 93 at 1.3 times, and 35 at 1.2 times.
- A growth under four seconds in one file is never named for it. It counts in `ci_time_suite`.
- A run whose times were never read is in no comparison.

## Giving the work on

The agent that operates the checks holds one wait on a Lervo record:

```sh
lervo work wait <item-id> --run --within 23h -- node scripts/quality/ci-time-watch.mjs await --after <number>
```

| Exit | Meaning                                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Something new grew. Assign each finding to the agent of its first pull request, with the finding's text. Wait again with the number shown.                                                                                    |
| 3    | Nothing new in 22 hours, in which both were read. Wait again with the same number.                                                                                                                                            |
| 2    | `ci_time_watch_silent`: no file times were read for 32 hours, no job times for 13, or one of them never in the whole wait. A sweep that ended without reading them does not count. Its notes say why. Repair the watch first. |

A finding is answered by a faster test or by the reason its time is needed. Leaving a test out, loosening it, or listing it as allowed answers nothing. A `ci_time_runner_wait` or a `ci_time_slow_machine` goes to the agent that operates the checks.
