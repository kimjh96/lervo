# ADR-0741: Run main checks within the runner cap

Status: `proposed`
Decision date: 2026-12-06
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 1), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 2)
Related: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), pli_0acad109

## Context

A release waits for a green `main` head (ADR-0712, decision 2). On 2026-12-06 that head was slow to turn green, and the product owner named main CI the release bottleneck. The measurements below cover the 69 Code quality push runs on `main` that day. The raw data is kept with the release records (`main-ci-2026-12-06`).

- **Wall time.** Median 25.0 minutes, p90 51.9, maximum 58.7.
- **Where a run waits.** The slowest run, `71c3ec6e8` at 07:25Z, waited 5 minutes for its plan job and queued its four test shards for 18 to 24 minutes before they ran for 10 minutes each. Across the day, the p90 queue of a job was 9.2 minutes for test shards and 9.8 minutes for the verification job.
- **The cap.** The account runs at most 20 Linux jobs at once. From 07:15Z to 08:20Z, 19 to 21 jobs ran every five minutes. In that window, pull request Code quality runs used 844 job-minutes and `main` push runs used 633.
- **Why `main` costs so much.** Branch protection has no up-to-date rule, so a merged tree differs from the one its pull request verified, and a push finds no tests receipt to reuse. Each of the 12 merges in that window ran all four shards, and they queued behind each other as much as behind pull requests.
- **The chain.** A test shard needs the release artifacts job, which needs the plan. Even with free runners, tests start about 8 minutes after the push.

## Options

1. **Superseded pushes skip the suite.** Once a newer push to `main` exists, an older push run that has not started its tests skips them. This saves the most, but the main guard (ADR-0725, decision 2) then cannot tell which merge broke `main`, and it reverts a single merge only when that merge's parent passed.
2. **Reuse per test file on `main`.** ADR-0565 records what each test file reads. A push reruns only the files whose recorded inputs differ from a passing run on a tree that its pull request or an earlier push verified. Every merge keeps its own verdict, so the guard still names the merge. The shadow job has measured this since ADR-0565 and stopped loading history for lack of API budget (ADR-0718, pli_26f915f5).
3. **Buy capacity.** Larger or more runners. This costs money each month and does not remove the duplicate work.

## Decision

Option 2. It removes the cause, the full suite on a tree that was mostly verified already, and keeps the guard's per-merge verdict that options 1 and 3 do not.

- A `main` push plans its tests as a pull request does after ADR-0725, decision 1, with one difference: the baseline is the newest passing tests receipt among the merged pull request's last run and the earlier pushes that `main` contains. A file whose recorded reads are unchanged against that baseline reuses its result; every other file runs.
- An unreadable baseline, a missing read record, or a changed toolchain digest selects the full suite, as today.
- Release preparation commits and the daily audit keep the full suite.
- The shadow job's history load moves to the plan, which reads one baseline instead of 30 hours of runs, so it fits the API reserve of ADR-0718.

## Consequences

- A typical merge runs only the files the other merges since its pull request touched, so most pushes take the plan time and a few minutes of tests.
- Fewer `main` jobs leave runners for pull requests, so their queue shortens too.
- A file that reads something its record does not list can pass on `main` while broken. ADR-0565's shadow measured this risk; the daily audit's full suite bounds how long it can hide.

## Limits

- The 20-job cap stays. A burst of more than about five pull request runs at once still queues.
- The test-artifacts chain stays. Shortening it needs the test build split from release metadata, which is separate work.

## Verification

- Plan tests: a push whose merged pull request passed on an older base reruns only the files whose reads differ, a push with no readable baseline runs the full suite, and a release preparation always runs it.
- After the change ships, one day of `main` push runs is measured the same way as above. Done when the median and p90 wall time are reported and no release waits more than 20 minutes for a green head.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. The plan change and its tests, behind the existing shadow comparison for one day, then enforced (Sena).
3. The measurement day, reported on pli_0acad109 (Sena).
