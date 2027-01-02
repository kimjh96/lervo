# ADR-1183: Run only what a tree has no proof for and merge from the check itself

Status: `accepted` (steps 1 and 2; steps 3 to 6 ended)
Decision date: 2026-12-31
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (decision 8), [ADR-1202](1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md) (order, step 3), [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (order, step 4), [ADR-1215](1215-stop-every-proof-after-a-missed-one-until-its-repair-is-on-main.md) (decision 10), [ADR-1225](../test-reuse/1225-end-every-proof-when-the-global-setup-of-its-tests-reads-something-else.md), [ADR-1227](../test-reuse/1227-end-a-proof-when-what-made-its-input-was-not-seen.md), [ADR-1228](../test-reuse/1228-compare-the-whole-of-every-module-a-test-loaded-not-the-functions-of-one-run.md)
Amended by: [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Related: `pli_153622936c561ddb3389f13c`, `pli_d6502902af6a96c20afad954`, `pli_f37e9ae5c3e44ab6dd879dbe`, `pli_e90ad800525e721495c07f3d`; [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md); [evidence](../../../../evidence/quality/test-and-merge-flow.md), [order of work](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

The owner asked for the tests and the way to `main` to be designed again from nothing. The aim was ten minutes, then five from the last fix to `main` without the review, and never at the price of a defect caught. Without a wait a landing takes 22 to 24 minutes. With the waits of 2026-12-30 and 12-31, the last fix took a median of 2.53 hours to reach `main`, without the time before somebody asked for the landing.

Three causes hold nearly all of it:

1. **The same tests run again and again.** A pull request, its landing, and `main` each run most of the suite. The 20 runners were busy 96% of a day, so every job waits.
2. **One changed file reaches almost every test.** A test imports a package whole, through its `index.ts`. What a test reads therefore says little about what it uses: the median change reaches 3,451 of 9,226 seconds of tests by files read, and 827 by functions run.
3. **Work waits for turns.** A build stands before every test, a landing is driven by agents that look every two minutes, and nobody may ask for a landing before the check has passed.

## Decision

**A passed test is a proof for every tree in which what it used is the same. One command finds what a tree has no proof for and runs only that. The pull request, the landing, and `main` all use it.**

### What a proof is

1. **A proof names a test file, all it used, and the run that passed it.** Used means: the text of each product function it ran and of the code its modules run on load; the bytes of every other file, and of a source file it read as text; each listing; each path it looked for and did not find; each package version; and the Node, Git, and system release. Any difference ends the proof. This replaces the units of ADR-0725 and ADR-1159 and the branch and 24-hour limits of ADR-0565.
2. **What cannot be seen is never a proof.** A file with an unseen input, such as a child process without the recorder, runs whenever a package it touches changes. An unreadable or unknown record means run.
3. **Settings count only where they are used.** Today a line in any `package.json` ends every record. A manifest, a lockfile entry, or a `tsconfig` ends only the proofs of the tests that used it.
4. **Only trusted runs give proofs.** They come from this repository's branches, never from a fork. A change to the recorder, the comparison, the test setup, or the workflow runs the whole suite, and its proofs serve no other branch before it is on `main`.
5. **A failure ends the older proofs of that file for the same content.** An unsteady test is judged by decision 9.

### The way to `main`

6. **The check starts at the push, beside the review.** Fast checks of the whole tree always run: types, lint, conventions, lengths, documentation, links, numbers, and release intent. Tests without a proof run beside them, in as many jobs as their time needs. Tests that need no built output do not wait for the build. A newer push ends the older check.
7. **An agent may ask for the landing before the check ends.** The request still names the approved head, and it takes effect when that head passes.
8. **The landing joins up to ten heads on `main` and runs what the joined tree has no proof for.** That is what two sides both reach, and the fast checks. When `main` has not moved since the check, everything has a proof and nothing runs. If `main` moved, it starts over with what the move reaches. A failed landing is halved as today.
   - **One landing step moves `main`.** It is a short run of its own, from the workflow file on `main`. Every request, the end of a landing's check, the end of a head's check whose landing is asked, and a timer of 15 minutes start it, and only one runs at a time.
   - **It does what is missing, and nothing twice.** It moves `main` to the verified commit with one request, which GitHub refuses when `main` is no longer the commit the check stood on. It starts the release work of decision 12 for the head of `main`, and then the landing of the requests that wait. A step that was cut off is continued by the next one.
   - **It is never a job of the landing's check,** whose workflow text comes from the joined pull requests. The repository's default token becomes read-only. A workflow on our own branches can still ask to write, so for our agents this is a promise. It is a barrier only for forks.
9. **A failed test runs again in the same job.** If it then passes, it is unsteady, and what differs from `main` decides.
   - Nothing it used differs, and none of its input is unseen: the check goes on.
   - Something differs or cannot be seen, and the list of unsteady tests holds the same test name with the same error: it must pass five more times. A new defect that fails half the time is then caught 49 times in 100, not 25.
   - Otherwise the change may have caused it, and the check fails.

   Only whole runs of `main` add to the list, and an entry ends 14 days after it was last seen there. Every event is recorded with its count and opens or updates a work record. An unsteady pass is no proof.

10. **`main` runs nothing for a tree that is proven.** Every six hours the whole suite runs on `main` without any proof. Only a whole run can see a hole in the proofs. When it finds one, the guard runs the failed files on the merges since the last whole run, halving them, and opens the revert as ADR-0725 says. The reason is recorded as `proof_missed`, and reuse stops for every test with that kind of input until the cause is repaired. The stop is a mark in the repository, `refs/lervo/proof-stops`. Each plan reads it, and the landing step reads it again just before it moves `main`: a landing that used a stopped proof runs those tests first.

### The release

11. **The whole run before a release is the candidate's own.** It runs without any proof on the exact commit that the tag will name, as today, and no second one runs on `main` for it. The tag still needs that run (ADR-0712, ADR-0767).
12. **A landing starts what a passed push to `main` starts today.** The landing step starts both release preparations at the head of `main`, which the landing's check verified. An open candidate stays as it is, unless decision 14 replaces it. No candidate is prepared while `main` is marked red.
13. **A red `main` still holds back no verified tag** (ADR-0725, decision 4). The step that only tags runs after every landing and every whole run, whatever its verdict. When the candidate's own run fails on a test, nothing is tagged, and decision 14 applies.
14. **A failed candidate says whose defect it is.** When a test fails twice in the candidate's own run, the failed files run without proofs on the commit it was prepared from, and once more if they fail.
    - They fail there too: `main` has the defect. It is marked red, and the guard searches. If a proof had covered them, this is a `proof_missed` (decision 10). The mark ends with any landing or whole run in which those files ran without proofs and passed, and the landing step then prepares the candidate again.
    - They pass there: `main` stays as it is, and a work record opens. The next landing prepares the candidate once more. If the same files fail again, only a landing that reaches them, or a run by hand, prepares it again.
    - They cannot run there: the cause is unknown, a work record says so, and the second case applies.
15. **Nobody goes first.** We know of no GitHub setting that puts one waiting job before another, so a candidate, a landing, and a check wait alike.

### What stays out

The commit status that holds a head (ADR-0786, ADR-1000), reruns after `main` moved (ADR-1035), test units, the separate shadow job, and the whole suite after each merge end with the step that replaces them. The approval by work records, the landing of ten, the halving, the guard, and the release and distribution checks (ADR-1162) stay. Until such a step lands, the older records hold unchanged; that step's change amends them.

## How long it takes

Five minutes is a direction and not a line. No pull request of the replay came under it. These are minutes, median and p90, replayed for 106 real pull requests with ten whole runs a day: four on `main` and six for releases. A landing step is counted as 60 seconds and waits for a runner like any job. The plan, 0.4 minutes, comes on top. The same 106 took 152 and 248 minutes in fact.

| Runners | What is done                           | Check      | Landing    | Both       | Within 10 minutes |
| ------- | -------------------------------------- | ---------- | ---------- | ---------- | ----------------- |
| 20      | Every step                             | 9.5, 22.9  | 10.8, 29.9 | 22.7, 54.0 | 18 of 106         |
| 20      | Step 4, the recorder's gaps still open | 13.4, 31.8 | 21.0, 69.4 | 44.4, 94.1 | 12 of 106         |
| 40      | Every step                             | 4.5, 7.8   | 6.5, 9.4   | 11.4, 16.4 | 40 of 106         |
| 40      | Step 4, the recorder's gaps still open | 5.0, 8.4   | 6.9, 11.0  | 12.3, 18.6 | 33 of 106         |

The jobs of two real landings were also run on GitHub. With runners free, the tests of one at the median took 2.5 minutes and of one at p75 3.3, beside 80 seconds of fast checks and about three minutes of the typed lint rule. One unsplit file took 4.8.

- **What a person waits for.** The check runs beside the review, so when the review takes longer than the check, only the landing is left: about 7 minutes on 40 runners and 11 on 20. How long reviews alone take was not measured.
- **Why both together stay over five.** Both the check and the landing pay a plan, half a minute of set-up, and then the longest job, which is the typed lint rule, a part of the ADE, or the build with the tests that read it. On 20 runners they also wait for one.
- **What going lower would lose.** Without the check of the joined tree, the duplicate number, the type error, and the count of two weeks that only a joined tree showed would have reached `main`. Without the function records of child processes, defects behind a spawned command line would.
- **When it grows.** The suite grew 1.72 times in a month. Work now follows the change and not the suite, but 20 runners do not carry twice the pull requests: both together then take a median of 334 minutes. On 40 they take 16.2, or 27.8 while the recorder's gaps are open (492 on 20). GitHub Pro has 40; its price stood on none of the pages read, so it is unknown. The design does not depend on it.
- **Releases.** A whole run takes a median of 18 minutes on 20 runners and 7 on 40.

## What it catches and what it misses

- **Two weeks of real failures.** Of 228 failures of a test that a change repaired, 203 would rerun. Of the other 25, 22 are unsteady tests and one is a link the documentation check finds. **Two are real defects the replay misses:** `work-move` and `terminal-turn-end-deadline-steps`. The replay knows only which functions a test runs today, and both functions that broke them have since moved or gone. By the stack of one and the code of the other, those tests ran the changed function, so a record of that week would have named them. That is read, not measured. Step 3 measures it before any test is skipped.
- **How sure that is.** The failures come from few changes, so runs are counted: 2 of 114 missed allows a rate up to 5.4% (95%).
- **Later than today, up to six hours:** a defect that depends on time, on load, or on an input the recorder does not see. 52 of 77 failures of unsteady tests would have shown only in a whole run.
- **Not judged here:** defects the present suite does not catch either.

## Order

Each step is one or a few pull requests, measured before the next. The [roadmap](../../../../roadmap/operations/test-and-merge-flow.md) has the conditions.

1. Faster parts that change no result: build and check types with TypeScript 7, four packages at a time, run the one typed lint rule in its own job, let tests start without the build, split the six files over 90 seconds, and stop running the ADE's Vitest tests twice. Cut its browser suites into more parts only once runners are free.
2. The landing that merges itself, early requests, and the whole suite on `main` every six hours.
3. Proofs by functions, in shadow. The six-hour runs on `main` record. After a failure, that one test file also runs once, recorded, on the exact tree where it last passed, and that record gives the mark. No pull request, landing, or release waits for either. Proofs skip nothing until 100 failures that a change repaired and 300 planted faults were all marked to run, however many days that takes. Failures from before the recorder count: each is run again on its own trees with the recorder laid over them. New ones fill only what those leave open. A failure whose change edited the test file itself does not count towards the 100. What counts as repaired or unsteady is settled before anyone sees the marks. One miss starts the count again.
4. Proofs decide. The old holds, units, and shadow leave in the same change.
5. The recorder sees child processes. Then the ADE's scenes get proofs.
6. Overlapping tests are judged one by one, in their own reviewed changes. A test goes only when every fault planted in what it runs is still caught by another. No test is deleted or loosened before.

## Alternatives

- **Keep results by files read alone.** It is simpler. But the 99 runs compared held only four failed test files, and it would have kept one of them as passed, an unsteady one, so they prove little. And it keeps 12% of the time in real runs, 31% without gaps, because of the barrels.
- **Import past the barrels.** 3,451 seconds become 2,668, and nine test files break.
- **More workers, a memory disk, Arm, newer Node, huge pages, Vitest 5.** None gained more than the difference between two runners. Vitest 5 may come later by itself.
- **Merge first and revert.** `main` would break for everyone, and other teams' reverts found only part of the causes.
- **Learned selection.** It misses defects by design.
- **GitHub's merge queue and larger runners.** They need an organization. Rented runners would cost about $110 to 170 a day for today's work.

The evidence page has versions, dates, links, and prices.

## Consequences

- The recorder and the comparison become part of what guards `main`. A fault in them can pass a defect for up to six hours. Decisions 2, 4, and 10 and the matrix of planted changes hold that risk.
- Recording functions makes a test file up to a third slower. From step 4 that falls on the few tests a check runs.
- About 13,000 lines of scripts and 17,000 of their tests run the present flow. Step 4 removes more than it adds, or its review says why not.
- **Rollback.** A repository variable turns proofs off, and every check runs the whole suite again. It needs no commit.

## Verification

- Each step writes the time from the last fix to `main` and from the request to `main` for one day before and one day after, with counts, by the scripts of the evidence page.
- Steps 3 and 4 write how many failures were marked to run, how many were not, and how many are unknown.
