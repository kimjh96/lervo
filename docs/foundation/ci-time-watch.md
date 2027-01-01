# Test and check times

Status: `active`
As of: 2027-01-02

A watch names test files, the suite, and jobs that take longer than they did, with the pull requests that came with it. [ADR-1224](../decisions/operations/services/check-times/1224-notice-growing-test-and-check-times-and-name-their-cause.md) says why. **No check, landing, or release waits for it.**

## The sweep

`.github/workflows/ci-time-watch.yml` runs every six hours and by hand, on `main`. `scripts/quality/ci-time-watch.mjs sweep` reads the whole runs of `main` and the jobs of landings and `main` since the last sweep. It leaves the artifact `lervo-ci-time-watch` for 90 days: `report.md` for people, `state.json` for the next sweep.

The times of a file come from the test input ledgers of the run (ADR-0565). Each is divided by the run's pace, the median ratio of its files to their usual times.

| Finding                 | Named when                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci_time_slowed_file`   | The best of a file's newest four times is 1.3 times the upper quartile of up to twelve before, and four seconds over it. Once, until it is back.                  |
| `ci_time_slow_new_file` | A new test file takes 30 seconds or more in both of its first two runs                                                                                            |
| `ci_time_suite`         | The median of the newest four sums of all files is 1.1 times the least it was since it was last named                                                             |
| `ci_time_pace`          | The newest four runs are all 1.15 times slower for every file. This is the machine, the tools, or a shared set-up; the times do not tell which.                   |
| `ci_time_slower_job`    | The lower quartile of a job's newest 20 times is 1.15 times the least its median was, and a minute over it. Shards count as one job, by the longest.              |
| `ci_time_runner_wait`   | The median wait for a runner over the newest 60 runs is five minutes or more. No test is slower then; more runs ask for the same runners. Once, until it is over. |

The limits are named values in `scripts/quality/lib/ci-time-rules.mjs` and `ci-time-jobs.mjs`. Change one only with a replay of real runs, in their order and shuffled, and write both counts.

| How a pull request is tied to it                         | Meaning                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `changed the test`                                       | It changed the test file, and came in right before the first slower run    |
| `changed a file it reads`                                | The run's ledger names a file that it changed                              |
| `its test files take longer`                             | The suite's growth in the files it added or changed last, with the seconds |
| `changed what every test runs with`                      | It changed a manifest, a workflow, or the CI checks                        |
| `changed what the job runs, where its time changed most` | The same for one job, or the app for an ADE job                            |
| `came in between`, `came in where its time changed most` | Only the time ties it to the growth. It is a place to look, not a cause.   |
| `Cause unknown`                                          | No merged pull request could be tied to it                                 |

| Note of a sweep           | Meaning                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `ci_time_watch_started`   | No earlier state was found, so it starts here. Files need nine whole runs before they compare |
| `github_budget_spent`     | It keeps 400 hourly requests for the checks and releases, and the next sweep reads the rest   |
| `ci_time_ledgers_missing` | A whole run left no complete set of file times, so it is in no comparison                     |
| `ci_time_commit_gone`     | GitHub no longer has the commit of a landing, so its jobs are in no comparison                |

A failure of Git or GitHub ends the sweep as failed, and so does a state of another contract (`ci_time_watch_contract`). The next one starts from the last state that was published.

## Giving the work on

The agent that operates the checks holds one wait on a Lervo record:

```sh
lervo work wait <item-id> --run --within 23h -- node scripts/quality/ci-time-watch.mjs await --after <number>
```

| Exit | Meaning                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | Something new grew. Assign each finding to the agent of its first pull request, with the finding's text. Wait again with the number shown. |
| 3    | Nothing new in 22 hours. Wait again with the same number.                                                                                  |
| 2    | `ci_time_watch_silent`: no sweep was read for 13 hours, so growth would stay unseen. Repair the watch first.                               |

A finding is answered by a faster test or by the reason its time is needed. Leaving a test out, loosening it, or listing it as allowed answers nothing. A `ci_time_runner_wait` goes to the agent that operates the checks.
