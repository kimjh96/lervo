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
2. **The pace of a run is taken out first.** It is the median of how its files compare with their usual times. So a slow machine, or a run that records functions, does not make a test look slower. What grows for every file alike is a finding of its own, and it says that the times do not tell the machine from a shared set-up.
3. **Six things are named,** each by a rule that was replayed on the real week and on shuffled orders of it. [Test and check times](../../../../foundation/ci-time-watch.md) holds the rules and their limits.
4. **Growth is measured from the least it was since it was last named,** not from last week. Otherwise a growth of two percent a week would never be over a limit.
5. **The cause is a pull request, and the finding says how it is known:** it changed the test, it changed a file the test reads, its test files account for so many seconds, or it only came in between. When nothing ties one to it, the cause is unknown.
6. **The work goes to a person through Lervo's records.** `ci-time-watch.mjs await` ends when a sweep names something new. A handed wait of `lervo work wait --run` on it wakes the agent that operates the checks, who assigns each finding to the agent of its pull request. It ends apart when no sweep was read for 13 hours, because then silence says nothing.
7. **Nothing is exempt by name.** There is no list of files that may be slow. A finding is answered by making the test faster or by writing why its time is needed.

## Alternatives

- **A check that fails the pull request.** One run of a file says too little: its time there swings by a third and more. A rule strict enough to find growth would fail pull requests that changed nothing, and a loose one would pass the small steps that made the week's growth.
- **A time budget for each file.** It needs a number for each of 2,635 files and someone to raise it. The week's growth came from new files within any sensible budget.
- **A GitHub issue.** No agent is called by one, and reviews and work stay in Lervo's records.

## Consequences

- A file's growth is named after four whole runs of `main`, which is about a day. The first findings come after nine whole runs.
- A pull request's own jobs are not compared. They are the same jobs as a landing's with fewer tests, and their times follow what the pull request changes.
- **Pieces of a file that was split count as new files.** Three of the seven slow new files of the week were such pieces. Each still took 39 seconds or more.
- Step 4 of the rebuild changes which tests a landing runs, not the whole runs of `main`, so the rules for files and the suite stay. Its job `Tests without a proof` is a family of its own and starts from its own times.
- **Rollback.** Remove the workflow. Nothing else reads its artifact.

## Verification

- `scripts/quality/test/ci-time-sweep.test.mjs`, in a real repository: a test that one of three pull requests made slow is named with that one; a source change is found through what the test reads; a growth of many small tests names whose they are; a branch is not blamed for what it took over from `main`; and what could not be read is said and read next time.
- `ci-time-rules.test.mjs` holds each limit from both sides, and `ci-time-await.test.mjs` the three ways a wait ends.
- **The real week, replayed through the same code:** 26 findings in seven days, in which the suite grew by a quarter. 8 files slowed, 7 new files were slow, the suite grew one step, jobs took 8 steps, and runners were short twice. Of the 15 findings on files, 14 name one pull request and one names two.
- **Shuffled orders of the same week:** over 100 orders, 29 alarms for files, none for the suite, and one for the pace. Over 40 orders, 0.4 a week for the longest job, 0.1 for two others, and none for the rest.
- **Not seen yet:** a finding of the scheduled sweep on `main` that reached an agent.
