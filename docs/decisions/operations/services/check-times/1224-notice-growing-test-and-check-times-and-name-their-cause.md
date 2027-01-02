# ADR-1224: Notice growing test and check times and name their cause

Status: `accepted`
Decision date: 2027-01-02
Related: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md), [ADR-1202](../merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), `pli_6f8044f04fe2dbc295cd82e1`, `pli_9e401e21d60a5e0da584860a`

## Context

The tests and the merge checks grew slow over weeks, and the owner was the first to say so. The rebuild in the [test and merge flow](../../../../roadmap/operations/test-and-merge-flow.md) makes them fast again. Nothing would have said that they grow once more.

They still do. In the 46 whole runs of `main` from 2026-12-25T17:47Z to 2027-01-01T13:09Z, the test files together grew from 114 to between 141 and 143 minutes. Files added in that week account for 24.3 of the 27 minutes, files removed for -5.3, and files that stayed for 8.1. The longest test job of a landing grew from 12.7 to 17.5 minutes over 376 landings and main runs.

Comparing each file with its median is not enough. One file of a run can take eight times its usual time on a busy runner, and a whole run's pace swings between 1.03 and 1.27 of the usual. A rule of that kind named something in every shuffled order of the same runs, in which nothing can have grown.

## Decision

1. **A watch reads the times every six hours** and names what grew. No check, landing, or release waits for it, and it fails none. `ci-time-watch.yml` runs it on `main` with a read-only token and one runner.
2. **The pace of a run is taken out first.** It is the median of how its files compare with their usual times. So a slow machine, or a run that records functions, does not make a test look slower. What grows for every file alike is a finding of its own, and it says that the times do not tell the machine from a shared set-up. For a job, the steps that followed its longest one from run to run, before it grew, tell its machine, since all of them ran on it. Other jobs of the same run tell nothing: each has a machine of its own. When all the steps of a job stay slower for 40 runs, that is a finding too, without a pull request: a repository that grew slows every step like a machine does.
3. **Seven things are named,** each by a rule that was replayed on the real week and on shuffled orders of it. [Test and check times](../../../../foundation/ci-time-watch.md) holds the rules and their limits.
4. **Growth is measured from the least it was since it was last named,** not from last week. Otherwise a growth of two percent a week would never be over a limit. This holds for each file, the suite, the pace, and each job alike. After a finding, only times from that step on count, so the next one is not compared with what came before it.
5. **The cause is looked for where the time rose,** not where the newest times begin and not where the time changed most. `scripts/quality/lib/ci-time-change.mjs` places the rise between the least usual time and the new one, with one more run on either side. So a change that made a job faster is not blamed for the later one that made it slower, and one low time after the change does not move it.
6. **The cause is a pull request, and the finding says how it is known:** it changed the test, it changed a file the test reads, its test files account for so many seconds, or it only came in between. When nothing ties one to it, the cause is unknown.
7. **The work goes to a person through Lervo's records.** `ci-time-watch.mjs await` ends when a sweep names something new. A handed wait of `lervo work wait --run` on it wakes the agent that operates the checks, who assigns each finding to the agent of its pull request. It ends apart when no file times were read for 32 hours or no job times for 13, also when sweeps ran, because a sweep that read nothing says nothing of growth.
8. **Nothing is exempt by name.** There is no list of files that may be slow. A finding is answered by making the test faster or by writing why its time is needed.

## Alternatives

- **A check that fails the pull request.** One run of a file says too little: its time there swings by a third and more. A rule strict enough to find growth would fail pull requests that changed nothing, and a loose one would pass the small steps that made the week's growth.
- **A time budget for each file.** It needs a number for each of 2,635 files and someone to raise it. The week's growth came from new files within any sensible budget.
- **A GitHub issue.** No agent is called by one, and reviews and work stay in Lervo's records.

## Consequences

- A file's growth is named after four whole runs of `main`, which is about a day. The first findings come after nine whole runs.
- **Small steps of one file are missed.** A file that takes half as long again is named in two of five cases, and one that takes twice as long in 94 of 100. A stricter ratio of 1.3 gave nearly twice the false alarms. What is missed in one file still counts in the suite. [Test and check times](../../../../foundation/ci-time-watch.md#what-it-misses) holds the numbers.
- A pull request's own jobs are not compared. They are the same jobs as a landing's with fewer tests, and their times follow what the pull request changes.
- **Pieces of a file that was split count as new files.** At least three of the ten slow new files of the week were such pieces. Each still took 39 seconds or more.
- Step 4 of the rebuild, which would have changed the tests a landing runs, was taken out before it decided anything ([ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)). The watch never read it. The whole runs of `main` no longer record functions, so their files may get a little faster at that merge.
- **Rollback.** Remove the workflow. Nothing else reads its artifact.

## Verification

- `scripts/quality/test/ci-time-sweep.test.mjs`, in a real repository: a test that one of three pull requests made slow is named with that one; a source change is found through what the test reads; a growth of many small tests names whose they are; a branch is not blamed for what it took over from `main`; and what could not be read is said and read next time.
- `ci-time-rules.test.mjs` holds each limit from both sides. It also holds that a job that went from 15 to 6 to 8 minutes is named with the second change, and one that grew twice with each. `ci-time-await.test.mjs` holds the three ways a wait ends, and that sweeps which read nothing end it as silent.
- **The real week, replayed through the same code:** 35 findings in seven days, in which the suite grew by a quarter. 14 files slowed, 10 new files were slow, the suite grew one step, jobs took 8 steps, and runners were short twice. Of the 24 findings on files, 16 name one pull request, 5 name two, 2 name three, and 1 names four.
- **The first sweep on `main`** (run 53185280551, 2027-01-01T19:06Z) named one thing, and it was wrong: ESLint and Prettier from 5.7 to 7.3 minutes. Its type check had slowed by the same share, so the machines were slow, and the job was fast again by then. The pace of jobs was added for it. Over 395 runs with their steps, those hours now name nobody. Another step of the same job is named, from 4.6 to 6.1 minutes at the start of the week. In 200 shuffled orders ESLint and Prettier is named twice, where the rule before named it 5 times in 40.
- **The pace of a job against machines that were slow:** in 100 trials each, runs of the slowest machines of the week alone were named as growth 13 times with the steps the job has since 2027-01-01, and once while its type check still took a minute. One step at 1.5 times as long was named 100 and 98 times.
- **Every step of that job longer alike,** 100 trials each at 1.5 times, at 3 times, and at 3% more every 20 runs: all named as the machine or what all steps share. The real week, from 71 starts, and 200 shuffled orders of it named none.
- **Shuffled orders of the same week:** over 100 orders, 52 alarms for files, none for the suite, and one for the pace. Over 40 orders of the jobs, 5 for ESLint and Prettier before its pace was taken out, 2 for the tests, none for the other jobs, and 39 for the wait for runners, whose median of the week lies near its limit.
- **Slowdowns put into the real week,** in 65 files of 15 seconds or more, at four places each: [what it misses](../../../../foundation/ci-time-watch.md#what-it-misses) holds how many were named and how often the named commits hold the change.
- **Not seen yet:** a finding of the scheduled sweep on `main` that reached an agent.
