# Test and merge flow evidence

As of: 2026-12-31
Scope: the measurements behind [ADR-1183](../../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md). Times are UTC. A replay is named as one. Nothing here was measured after the decision was built. Its steps 3 and 4 were built later and taken out again; [ADR-1231](../../decisions/operations/services/test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) has their numbers.

## What the flow costs today

**From the last fix to `main`.** 117 pull requests merged from 2026-12-30T13:11Z to 12-31T13:45Z. The list holds the newest 150 merges, so it lacks 50 of the 162 since 2026-12-30T00:00Z. The start is the last commit or the opening, whichever is later, as in the replay:

| Part                                                    | Median | p90     | Counted |
| ------------------------------------------------------- | ------ | ------- | ------- |
| Last fix to passed checks                               | 0.96 h | 1.69 h  | 106     |
| Landing request to `main`                               | 1.36 h | 2.67 h  | 106     |
| Both, without the time between the pass and the request | 2.53 h | 4.14 h  | 106     |
| Last fix to `main`, review included                     | 2.85 h | 5.24 h  | 117     |
| Opened to merged, review included                       | 3.81 h | 10.38 h | 117     |

From the last commit alone, passing took 1.24 and 2.15 hours (110), because half of the pull requests were opened after it. A pull request took a median of 2 runs, a p90 of 4, and at most 9. The window holds waits from before #3192.

**Where the runners go.** From 2026-12-29T23:30Z to 2026-12-30T23:30Z the Linux jobs took 27,773 of the 28,800 minutes that 20 runners have: pull requests 22,662, landings 2,956, `main` 2,155. By work, tests of pull requests took 53%, their ADE jobs 18%, tests of landings 7%, lint 6%, tests of `main` 5%, ADE jobs of landings 3%, and builds 3%.

**A landing that does not wait.** #3254, #3255, and #3257 took 23.8, 22.1, and 23.5 minutes with no runner wait. In #3255: plan 0.4, native reuse 0.3, build 4.1, the slowest of six test shards 16.8, and the closing job 0.3. Lint ran beside them in 5.8.

**The ADE.** Six browser suites take 441 to 631 seconds each and the ADE checks 481 to 487, about 57 runner-minutes. The suites hold 724 scenes that run one after another, and the longest scene takes 63 seconds. Of 361 merged changes, 111 touch a file of the ADE jobs. The ADE checks run 1,887 Vitest tests that the shards run too.

## What the tests hold

The suite of `19dc0396fe`: 2,734 files, 23,534 tests, 9,226 seconds of file time at two workers. About 2,700 of those seconds load modules. The 10 slowest files hold 12.6% and the 100 slowest 43%. The suite had 1,231 files on 2026-11-01, 1,588 on 12-01, and 2,727 on 12-31.

**Overlap**, from the functions each test ran in its own process (2,715 files, 23,477 tests; child processes are not seen):

| Count                                                    | Files or tests | Seconds |
| -------------------------------------------------------- | -------------- | ------- |
| Product functions some test runs                         | 25,031         |         |
| Functions only one file runs                             | 5,470          |         |
| Functions more than 100 files run                        | 1,653          |         |
| Files that alone run some function                       | 1,096          | 3,717   |
| Files that alone run none                                | 1,619          | 5,491   |
| Fewest files that still run every function               | 1,587          | 4,611   |
| Tests that alone run some function                       | 1,091          |         |
| Tests that run just the functions of another in the file | 10,191         |         |

Two tests that run the same functions can still guard different behavior. These counts name where to look and are no list of tests to delete.

**Child processes.** One run starts 374,608, in 1,056 files that hold 7,553 of the 9,226 seconds. Starting one takes longer the more memory the parent holds: 2 to 4 ms at 130 MB, 7 to 18 at 500 MB, and 18 to 51 at 1.3 GB, the same on Node 22, 24, and 26. `canonical-rejection.test.ts` calls Git 5,548 times, 193 of them different, because the product asks again at each of about 362 fences.

## Why one changed file reruns the suite

Almost every test imports a package through its `index.ts`, so it reads the whole package. In 56 pairs of neighbouring recorded trees of `main` and its landings, the changed files were read by tests that hold 7,858 seconds at the median and 8,528 at p75. One changed file in `packages/repository-knowledge` alone reaches about 7,900.

What each of the 361 merges since 2026-12-28 has to run, in seconds of file time (whole suite 9,226):

| What a test is taken to depend on                             | p50   | p75   | p90   | Landing beside the next 3, p50 |
| ------------------------------------------------------------- | ----- | ----- | ----- | ------------------------------ |
| Every file it read                                            | 3,451 | 8,171 | 8,341 | 1,410                          |
| The modules its imports reach by name, barrels looked through | 2,668 | 6,335 | 8,172 | 1,305                          |
| The functions it ran, and what it read besides modules        | 827   | 4,379 | 8,228 | 599                            |

388 files with 4,334 seconds have an input the recorder cannot see, almost always a child process that started without it: a provider fixture, `ps`, a shell, or Git inside the repository. Until those gaps close, such a file runs when a package it touches changes. The medians are then 5,750 seconds by files read and 4,481 by functions. The table leaves out source files that a test reads as text, as ADR-1183 counts them. With them the median by functions is 829.

## What would have been caught

**Two weeks of failures.** 5,510 Code quality runs from 2026-12-17 to 12-31, 231 with a failed test: 131 repaired by a later change, 72 that passed again unchanged, 16 of another cause, and 12 unknown. They hold 329 pairs of a run and a failed file that still exists. The script called a failure repaired only when the repair touched a file the failed test had read. So the 26 pairs left over were read one by one as well, and two of them are real and moved to the first row. The raw list holds 343 pairs. Left out are 8 that got no verdict and 6 whose file no longer exists, 5 of them repaired.

| Verdict of the failure     | Pairs | Rerun by files read | Rerun by functions |
| -------------------------- | ----- | ------------------- | ------------------ |
| Repaired by a later change | 228   | 209                 | 203                |
| Passed again unchanged     | 77    | 31                  | 25                 |
| Other cause or unknown     | 24    | 11                  | 8                  |

The 25 repaired pairs that functions would not rerun:

- 22 are tests that fail now and then on several branches that share no change: `knowledge-host-resident-newer-schema`, `workspace-start-command` (`ENOTEMPTY`), `checkout-changed-files`, `loop-owner-deadline`, `terminal-memory-meter`, `managed-deliberation`, `query-read-observation`, and one race each in `supervision-process-recovery` and `conversation-closed-lease`.
- 1 is a missing back link, which the documentation check finds on every tree.
- **2 are real, and the replay misses them.** It knows only which functions a test runs today.
  - `work-move` (run 50397060921, `this.ports.handsOut is not a function`). Its stack names `dueAfterCutOffs`, which that change edited in place. The function has since moved.
  - `terminal-turn-end-deadline-steps` (run 51790770819). The change edited `preTurnTips`, which `turnAuthoredFiles` always called and this test runs. The function is gone today.
  - A record of the same week would have named both. That follows from the stack and the code, and is not a measurement.

One more real failure, `custom-properties` (run 50757476129), was repaired in `dock-room.ts`, a source file the test reads as text. The first replay looked only at functions and missed it. With text included, as decision 1 of ADR-1183 says, it reruns, and it stands among the 203.

Of the 24 pairs of another or unknown cause, 16 would not rerun:

- 11 show the same failing test on 2 to 16 branches: `knowledge-host-resident-newer-schema` (16), `checkout-changed-files` (13), `loop-health` and `resident-full-cycle` (6 each), `long-stage-upgrade-yield` (3, two pairs), `knowledge-freshness-gate` (3, two pairs), `coordination-initialization-lock` (3), `canonical-integration-upgrade-yield` and `terminal-session-start-knowledge` (2 each).
- 5 were seen once and stay unknown: `resident-wake-fence` twice (a clock ten seconds off, a timeout), `workspace-room-running` (`EEXIST`), `source-fingerprint` (a timeout), and `checkout-kept-index` (a file rewritten within one second). None of those changes edited a function the test runs today.

The 203 come from 112 runs, so they are not independent. Counted by runs, 2 of 114 missed, which allows a true rate up to 5.4% (95%).

**An unsteady test can hide a real failure.** 41 test files passed again unchanged at least once in the two weeks. 54 of the 226 repaired pairs that the script named (24%) come from those same files, though some of the 54 may be unsteady failures too. So a list of files that may fail would cover a quarter of the repaired failures. By calculation, a new defect that fails half the time is caught 50 times in 100 when one failure counts, 25 when one pass after it is enough, and 49 when five more passes are asked. For one that fails three times in ten it is 30, 9, and 26.

**Compared with the push before.** The replay chose by the whole change of a pull request, while a proof may come from its last push. Orin chose again for the 65 repaired pairs whose test passed on an earlier push. Seven rerun by the whole change and not by the narrow one: 2 are documentation links, 2 are `loop-health`, which the rule for unseen input reruns, and 3 show no link to the changed files. None is a confirmed new miss. What `main` changed between the pushes is not in this count.

**Failures beside the tests.** Of 348 failed jobs, 155 are merge conflicts with `main`, about 42 documentation checks, 28 lint, convention, and length checks, 65 ADE browser suites, 32 ADE checks, 12 release attestations, and 10 builds. The new flow runs the same checks. Failures that only a joined tree showed were one test (a count of validators, rerun by files read) and checks of the whole tree: a duplicate decision number, a back link, a document over its bound, a folder of 25 files, function length, conventions, a missing release intent, and one type error. Six landings failed on a test, and all six tests passed on the same heads later.

**Results kept across branches.** 99 runs of 2026-12-29T18:50Z to 12-31 with complete ledgers hold 264,457 results. Each was compared with the last ten passed runs of any branch by the bytes of its recorded inputs. Only four of these results are failures, and one of the four would have been kept as passed: `resident-full-cycle.test.ts` on `lervo/release-ade`, a test that also failed and passed on unchanged trees. Four are too few to say how often reuse hides a failure. The official shadow, which keeps results only within one branch and 24 hours, had no false reuse in 100 reports and 268,724 results.

| Rule                                                           | Time kept |
| -------------------------------------------------------------- | --------- |
| Any changed manifest, lockfile, or test configuration ends all | 8%        |
| Those count only for the tests that used them                  | 12%       |
| The same, if the recorder had no gaps                          | 31%       |

The first row was read on 79 of these runs. The toolchain had 18 forms in two days, because the manifests alone had 13, while Node, pnpm, and Git never changed. The low share follows from the barrels above and from runs that skip many merges.

## Candidates measured here

One shard of the suite (453 files) on GitHub's runners, two rounds where two numbers stand. The same setting differs by up to 1.45 times between runners, so a gain below that is not shown.

| Candidate                           | Version            | Before       | After        | Verdict                                                                    |
| ----------------------------------- | ------------------ | ------------ | ------------ | -------------------------------------------------------------------------- |
| 3 workers for 2                     | Vitest 3           | 619, 603 s   | 470 to 738 s | No sure gain                                                               |
| 4 workers                           | Vitest 3           | 619, 603 s   | 471, 589 s   | Small, unsure                                                              |
| Files on a memory disk              |                    | 619, 603 s   | 485 to 783 s | Rejected: 6 files fail, no sure gain                                       |
| Huge memory pages                   | kernel setting     | 691, 738 s   | 595, 659 s   | Rejected: starting a process takes as long                                 |
| Arm runner, 3 and 4 workers         | `ubuntu-24.04-arm` | as above     | 507 to 613 s | No sure gain                                                               |
| Newer Node                          | 24                 | as above     | 626 s        | No gain                                                                    |
| Ledger off                          |                    | 619, 603 s   | 596 s        | The recorder costs nothing one can see                                     |
| Named imports sent past the barrels | own Vite plugin    | as above     | 473 to 577 s | Rejected: 9 test files break, because they replace a module                |
| Vitest 5                            | 5.1.2, 11-25       | 691, 738 s   | 414, 603 s   | Later: 3 files fail and our global setup uses an API it removed            |
| Vitest 5 with its module cache      | 5.1.2              | 691, 738 s   | 619, 708 s   | Rejected                                                                   |
| Type check                          | TypeScript 7.1.2   | 87 s         | 11.7 s       | Taken: finds the planted error                                             |
| Build, one package at a time        | TypeScript 5       | 208 s        |              | Today                                                                      |
| Build, four at a time               | TypeScript 5       | 208 s        | 121, 124 s   | Taken first                                                                |
| Build                               | TypeScript 7.1.2   | 121, 124 s   | 28.9 s       | Taken: 5,028 of 5,029 JavaScript files outside the ADE have the same bytes |
| ESLint without its one typed rule   | same               | 197, 232 s   | 70, 84 s     | Taken: the typed rule gets its own job                                     |
| ESLint, four threads                | same               | 271 s        | 210 s        | Covered by the row above                                                   |
| oxlint                              | latest on 12-31    | 197, 232 s   | 0.4 s        | Later: it does not run our own rules                                       |
| Function record in each test        | Node inspector     | 470 to 738 s | 740 to 783 s | Taken: costs up to a third, on the few tests that run                      |

## Candidates read about

Versions, dates, and prices come from the linked pages, read on 2026-12-31. An undated page is named so.

| Candidate                                     | Source                                                                                                                                                               | Price                                                                                                                           | Verdict                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Record what each test opens, run what changed | [Stripe, 2026-04-09](https://stripe.dev/blog/selective-test-execution-at-stripe-fast-ci-for-a-50m-line-ruby-monorepo): a median of 0.5% of tests; no miss rate given | own work                                                                                                                        | Taken, one step finer because of our barrels                                               |
| Select before the merge, run all later        | [Shopify, 2020-06-11](https://shopify.engineering/spark-joy-by-running-fewer-tests): 99.94% recall, 5 missed failures in 8,360 commits; the full run catches them    | runner time                                                                                                                     | Taken: the full run stays                                                                  |
| Learned selection                             | [Meta, 2019-05-29](https://arxiv.org/abs/1810.05286): misses up to 0.1% of faulty changes                                                                            | unknown                                                                                                                         | Rejected: misses by design                                                                 |
| Merge first, revert on failure                | [SafeRevert, 2024-05-27](https://hackthology.com/saferevert-when-can-breaking-changes-be-automatically-reverted.html): 55.7% recall, 0.5% wrong reverts              | none                                                                                                                            | Rejected: `main` would break                                                               |
| GitHub merge queue                            | [GitHub, undated](https://raw.githubusercontent.com/github/docs/main/data/reusables/gated-features/merge-queue.md)                                                   | none                                                                                                                            | Not available: the repository belongs to a user account                                    |
| Larger GitHub runners                         | [GitHub, undated](https://docs.github.com/en/actions/how-tos/manage-runners/larger-runners/manage-larger-runners)                                                    | [$0.022 a minute for 8 cores](https://docs.github.com/en/billing/reference/actions-runner-pricing)                              | Not available, same reason                                                                 |
| 40 seats instead of 20                        | [GitHub limits, undated](https://docs.github.com/en/actions/reference/limits): Free 20, Pro 40, Team 60                                                              | GitHub Pro: unknown, on neither the pricing nor the plans page                                                                  | The simplest gain; the owner's to decide                                                   |
| Namespace runners                             | [Namespace, undated](https://namespace.so/docs/solutions/github-actions), personal accounts allowed                                                                  | [$0.0010 to 0.0015 per vCPU-minute](https://namespace.so/pricing), about $110 to 170 a day for today's 27,773 four-core minutes | Rejected: money for what fewer tests give free, and repository content leaves GitHub       |
| Blacksmith, Depot                             | [Blacksmith](https://docs.blacksmith.sh/introduction/quickstart), [Depot](https://depot.dev/docs/github-actions/overview), both undated                              | from $0.004 and $0.006 a minute                                                                                                 | Not available: they need an organization                                                   |
| Own machines as runners                       | [GitHub, undated](https://docs.github.com/en/actions/reference/security/secure-use): almost never for a public repository                                            | hardware                                                                                                                        | Rejected: a stranger's pull request could run there, and the owner's Mac comes first       |
| Bazel, Nx                                     | [Bazel 9.4.0, 2026-12-18](https://github.com/bazelbuild/bazel/releases), [Nx sandboxing, undated](https://nx.dev/docs/kb/sandboxing)                                 | free; Nx's price unknown                                                                                                        | Rejected: they key on declared inputs or need a hosted cluster, and our recorder sees more |
| Bun, Rstest                                   | [Bun 1.3.13, 2026-04-20](https://bun.com/blog/bun-v1.3.13), [Rstest 1.0.2, 12-31](https://github.com/web-infra-dev/rstest/releases)                                  | free                                                                                                                            | Rejected: they shorten loading, and child processes hold most of our time                  |
| Datadog Test Impact Analysis                  | [Datadog, undated](https://docs.datadoghq.com/tests/test_impact_analysis/)                                                                                           | [$20 a committer a month](https://www.datadoghq.com/pricing/?product=test-optimization)                                         | Rejected: it can miss data files and dependencies                                          |
| Retry in the same job, keep a record          | [GitHub, 2020-12-16](https://blog.github.com/engineering/engineering-principles/reducing-flaky-builds-by-18x/): flaky red builds fell from 9% to under 0.5%          | own work                                                                                                                        | Taken                                                                                      |

## Replay of the new flow

`flow6.py` replays the pushes and landing requests of 106 merged pull requests, 2026-12-30T11Z to 12-31T13Z. The set-up of 35 seconds, the rate of 1.65 seconds of file time a second, the fast checks, and the build are the ones measured in the next section. A test job aims at two minutes. The plan, 0.4 minutes, is left out. Run it in the folder named under Limits: `python3 -I tools/flow6.py 60 <part> 8`, with parts 0 to 7.

- **The landing step** is a job of 60 seconds that waits for a runner like any other, one at a time. Requests, the end of a landing's check, the end of a check whose landing is asked, and a clock of 15 minutes start it. It does not exist yet, so its length is assumed. Its nearest kin, the main guard's run after a finished check, took a median of 17 seconds and at most 20 in 14 runs. At 20 seconds both together take 20.6 and 43.8 minutes on 20 runners, gaps closed and open, and 10.3 and 11.6 on 40.
- **Without a landing step** (0 seconds, `flow5.py`, as this page first said) the four are 21.6, 41.8, 9.4, and 10.4. Twice the pull requests on 20 runners suffer most, 334 minutes against 179, because each landing then waits in the full line once more.
- **Runners** are given first come, first served. An earlier form of this page gave them to landings first, but we know of no GitHub setting that does so.
- **Ten whole runs a day** compete with the rest: four on `main`, and six for releases, since 14 releases were tagged in 2.3 days.
- **Work of step 1 that is not done yet:** the six files over 90 seconds are taken as split, and the ADE as 12 parts. [More jobs need free runners](#more-jobs-need-free-runners) says why the ADE keeps its number for now. The last four rows leave both out but for the two longest files.

Minutes, median and p90, TypeScript 7 in the build:

| What runs                             | Runners | Check       | Request to `main` | Both, without review | Within 10 |
| ------------------------------------- | ------- | ----------- | ----------------- | -------------------- | --------- |
| Whole suite                           | 20      | 47.9, 115.0 | 115.2, 279.9      | 176.3, 365.6         | 0         |
| Whole suite                           | 40      | 10.0, 18.5  | 11.9, 28.5        | 23.1, 41.7           | 0         |
| By files read, gaps open              | 20      | 17.3, 43.6  | 29.2, 118.3       | 62.2, 145.5          | 9         |
| By files read, gaps open              | 40      | 6.1, 10.3   | 7.6, 12.6         | 14.3, 22.0           | 22        |
| By functions, gaps open               | 20      | 13.4, 31.8  | 21.0, 69.4        | 44.4, 94.1           | 12        |
| By functions, gaps open               | 40      | 5.0, 8.4    | 6.9, 11.0         | 12.3, 18.6           | 33        |
| By functions, gaps closed             | 20      | 9.5, 22.9   | 10.8, 29.9        | 22.7, 54.0           | 18        |
| By functions, gaps closed             | 40      | 4.5, 7.8    | 6.5, 9.4          | 11.4, 16.4           | 40        |
| Gaps closed, twice the pull requests  | 20      | 65.3, 121.2 | 232.0, 475.8      | 334.3, 534.1         | 11 of 212 |
| Gaps closed, twice the pull requests  | 40      | 5.9, 13.1   | 8.4, 21.0         | 16.2, 31.9           | 34 of 212 |
| Gaps open, twice the pull requests    | 20      | 86.8, 158.0 | 344.2, 606.8      | 492.3, 679.0         | 1 of 212  |
| Gaps open, twice the pull requests    | 40      | 8.4, 22.9   | 11.7, 50.4        | 27.8, 67.4           | 28 of 212 |
| Gaps open, ADE and long files uncut   | 20      | 14.4, 32.8  | 23.1, 69.6        | 50.1, 93.7           | 10        |
| Gaps open, ADE and long files uncut   | 40      | 6.0, 10.7   | 8.1, 15.5         | 15.1, 26.6           | 26        |
| Gaps closed, ADE and long files uncut | 20      | 10.7, 25.8  | 13.6, 36.6        | 25.0, 62.4           | 19        |
| Gaps closed, ADE and long files uncut | 40      | 4.7, 10.7   | 7.9, 15.1         | 13.5, 25.4           | 32        |

- **Under five minutes:** 0 of 106 in every row.
- **If landings could go first** on 20 runners, with gaps closed and no landing step: check 10.6, landing 6.0, both 19.1 and 39.0.
- **A whole run** takes a median of 18 minutes and at most 23 on 20 runners with gaps closed, 20 and 36 with gaps open, and 7 and 11 on 40 with gaps closed. The own checks of release candidates took 10 to 59 minutes for the command line and 39 to 199 for the ADE in the two weeks.
- **What the record of step 3 costs,** counted without the landing step. Tests chosen by files read stand for today's units here. On 20 runners, both together take 40.6 minutes without the record at a rate of 2.0, and 39.3 when only the whole runs record; at 1.83 it is 49.0 and 45.0. So recording in the whole runs costs nothing this replay can show. If every run recorded, at 1.65, it would be 63.1.

- **Why a six-hour record cannot judge a failure.** Over 14 windows of `main`, something a test runs may have changed for a median of 33% of the test files one hour after a record, 60% after three hours, and 66% after six (69%, 92%, and 94% of the test time). These are upper bounds. A function first called since then would look like a miss, and one no longer called would hide a miss. So step 3 records the failed file again on the tree where it last passed.
- **Landings that were cut off.** Of 143 Code quality runs on landing branches in the two weeks, 28 were cancelled and 1 failed. Why was not read. A landing step must therefore bear being stopped anywhere. In Orin's model of the first text, 7 of 84 orders of a request and a last job lost the request, and 4 started two landings.
- **What a workflow may write.** On 2026-12-31 the repository's default token could write, and no ruleset stood on `main` beside branch protection with its two required checks.
- **How many failures step 3 can count.** The 228 repaired pairs are 16 a day, in 9 runs a day. In 23 of the 202 pairs that functions marked, the change had edited the failed test file itself. Those rerun without any record and prove nothing about it, which leaves about 13 a day, so 100 take about eight days.

## The new flow, run whole

[Run 52991039802](https://github.com/kimjh96/lervo/actions/runs/52991039802) on 2026-12-31 ran the jobs the new flow would give two real landings, on the tree of `19dc0396fe`. "Middle" is a landing at the median of what functions leave to run, 119 files with 599 seconds. "High" is one at p75, 225 files with 2,452 seconds. Function and input records were on, and every test passed.

| Job                                                                                                    | Jobs | From start to end, seconds |
| ------------------------------------------------------------------------------------------------------ | ---- | -------------------------- |
| Types (TypeScript 7), documentation, architecture, conventions, scripts, and lint of the changed files | 1    | 80                         |
| Middle landing, tests                                                                                  | 2    | 110, 150                   |
| High landing, tests                                                                                    | 10   | 134 to 195                 |
| `memory-six-month-simulation.test.ts`, one file that both hold                                         | 1    | 289                        |

- Set-up took 27 to 38 seconds. The tests did 1.67 seconds of file time a second, between 1.37 and 2.13 by job.
- With runners free, the tests of the middle landing end after 2.5 minutes and those of the high one after 3.3. The one long file makes both 4.8 until it is split.
- The typed lint rule was not in this run. By the difference of the ESLint runs it takes 127 to 148 seconds, about three minutes with its set-up. The plan (0.4 minutes) and the closing job (0.3) come on top.
- So a landing takes about 4 minutes when runners are free and the long file is split. That is an addition of measured parts, not a run of the finished flow.
- The tests took a finished build. In the same run TypeScript 7 built everything in 28.9 seconds, and TypeScript 5 in 109.4, both four packages at a time. TypeScript 7 stops at 7 declarations in two packages that need a written type (`TS2883`), one argument in the ADE, and one test. The file that differs is the bundle of `apps/node-runtime`, one of those two packages.
- **Not measured: closing the recorder's gaps.** Two runs tried to see opened files from the kernel with `bpftrace`. The runner's kernel refused every probe but the one for new processes.

## More jobs need free runners

`shards.py` replays every recorded run of a day on 20 runners, with the queue between jobs. The jobs of the two days took 475 and 463 runner-hours of about 480. The first day has 204 runs with a full set of shards, the second 216, the push runs of `main` included. Each row but the first takes the faster build as done.

| Minutes from start to verdict, median and p90 | First day    | Second day  |
| --------------------------------------------- | ------------ | ----------- |
| As recorded                                   | 78.0 / 112.3 | 47.8 / 82.0 |
| Six shards, the ADE as recorded               | 51.1 / 77.0  | 38.9 / 72.1 |
| The ADE's browser suites in 12 parts          | 80.0 / 111.9 | 45.7 / 80.0 |
| The ADE's browser suites in 8 parts           | 61.7 / 91.5  | 42.1 / 75.0 |
| The ADE's browser suites in 4 parts           | 47.8 / 73.6  | 36.9 / 69.5 |

A second replay, written apart by the ADE's engineer and without the faster build, agrees: 12 parts take the medians from 78.0 to 95.6 and from 47.8 to 55.8 minutes. Two suites side by side in one job take them to 36.3 and 34.7, but scenes failed in 2 of 15 trial jobs, so that waits for a repair of the scenes that depend on time.

Each part has about 55 seconds of set-up (two runs read), and every other run waits for the runner it takes. More than six test shards made the wait longer as well. On 40 runners the number of parts moves the median by at most a minute (14.7 to 15.7). So the parts of step 1 that add jobs wait until runners are free, and [ADR-1187](../../decisions/operations/services/merge-admission/1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) frees some first.

## Limits

- The function record saw only the test's own process. Child processes that run product code count as gaps.
- The replay holds two days. It knows today's reach of each test, not the reach on the day of the change. That is why it misses two real failures.
- The verdicts "passed again unchanged" come from reruns of the same tree or from the same failure on branches without a common change.
- The recordings, scripts, and raw answers are in `~/.lervo/audits/haru/pli_15362293/` on the owner's Mac. Bora counted the times, the failures, and the replay again in `~/.lervo/audits/bora/flow-fa3d/`, and Orin the times and the failures in `~/.lervo/audits/orin/merge-flow-d2f16a3ee0/`.
