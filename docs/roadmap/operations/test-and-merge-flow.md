# Test and merge flow

Status: `planned`
As of: 2026-12-31
Decision: [ADR-1183](../../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md)
Evidence: [Test and merge flow evidence](../../evidence/quality/test-and-merge-flow.md)

## Outcome

The last fix of a pull request reaches `main` in the shortest time that catches the same defects. Five minutes without the review is the direction. Each step is measured on `main` before the next one starts, by the same scripts, for one day before and one day after.

The present flow stays described in [Code quality and commit CI](../../foundation/code-quality-and-commit-ci.md) and [its roadmap](ci-cost-and-duration.md) until a step here replaces a part of it. That step then changes those pages, amends the records it ends, and corrects the code comments that name them.

## Why each part of today's flow exists, and what becomes of it

Times are of one landing without a wait, #3255, unless named.

| Part                                    | Why it exists                                                  | Time                             | In the new flow                                                            |
| --------------------------------------- | -------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| Pre-push check on the Mac               | No runner is spent on what a few seconds can refuse (ADR-0704) | 1 to 4.5 min                     | Stays                                                                      |
| Plan                                    | Choose the tests, find a run to reuse                          | 0.4 min                          | Stays, and reads the proofs                                                |
| Native reuse                            | Mac files are not built again (ADR-0590)                       | 0.3 min                          | Done inside the plan                                                       |
| Build                                   | Tests of the built command line, release files (ADR-0496)      | 4.1 min                          | Half a minute; only its readers wait for it                                |
| Six test shards                         | Prove the change (ADR-0774, ADR-0779)                          | 11.9 to 16.8 min                 | Tests without a proof, in as many jobs as they need                        |
| Lint, types, conventions, documentation | Rules a test does not hold                                     | 5.8 min                          | Stays, about three minutes for the one typed rule, 80 seconds for the rest |
| ADE suites and checks                   | See the app as a person does (ADR-0800)                        | 7 to 10.5 min, 57 runner-minutes | Stays; whole verdict reused as now, by scene in step 5                     |
| Reuse shadow                            | Compare predictions with results (ADR-0565)                    | 0.9 min                          | Ends in step 4, when the comparison decides                                |
| Hold and rerun after `main` moved       | An old pass must not merge onto a changed `main` (ADR-0786)    | A new wait                       | Ends in step 4: a proof already names what it holds for                    |
| Landing of up to ten heads              | One run instead of ten (ADR-1047)                              | 22 to 24 min, 1.36 h with waits  | Stays, runs what both sides reach                                          |
| Drivers that look every two minutes     | A user's repository has no merge queue                         | Up to 10 min a step              | Ends in step 2: the last job merges                                        |
| Whole suite after each merge            | Catch what the selection missed (ADR-0725)                     | 2,155 runner-minutes a day       | Every six hours, without proofs                                            |
| Main guard                              | Repair a red `main`                                            | Only on failure                  | Stays                                                                      |

## Steps

Every step keeps every check. No test is deleted or loosened before step 6.

- [ ] **1. Faster parts that change no result.** Build four packages at a time with TypeScript 7 (208 to about 29 seconds), after its 9 places are corrected and the tools that need the older compiler keep it. Give the typed lint rule a job of its own. Let tests that read no built output start before the build. Split the six files over 90 seconds: `memory-six-month-simulation` (278), `effect-fence-exact-sweep` (160), `maintenance-quantum` (108), `effect-fence-await-gaps` (103), `work-command` (101), and `canonical-own-writes` (98). Cut the ADE's browser suites, eight jobs of 7 to 10.5 minutes, into twelve parts of about five. Run the ADE's 1,887 Vitest tests once. Move the dependency advisories, which fail for reasons outside a change, to the whole run and the release. Done when a day's landing without a wait is written beside 22 to 24 minutes, the count of tests and scenes is the same or the difference is named, and every shipped file, the ADE's included, has the same bytes from both compilers or is listed with the reason it differs. One is known: the bundle of `apps/node-runtime`.
- [ ] **2. The landing merges itself.** An agent may ask before the check ends. The last job merges the exact verified commit and starts the next landing, and only code of `main` holds the write permission. GitHub starts no workflow for a merge made with an Actions token, so that job also starts what a push to `main` starts today: both release preparations, the ADE release, and the step that only tags. `main` runs the whole suite every six hours, and a release candidate runs it on the commit to be tagged. This change amends ADR-0725 (decisions 2 and 4), ADR-0712, and ADR-1162. Done when a day of requests to `main` stands beside 1.36 h, a moved `main`, a withdrawn head, and a failed merge have tests, the guard finds a planted break between two whole runs, one command line release and one ADE release were prepared, tagged, and published this way, a verified candidate was tagged in a test while `main` was red, and tests show a failed candidate prepared again after the repair landed, and one that failed by its own preparation leaving `main` unmarked and not prepared at every landing.
- [ ] **3. Proofs by functions, in shadow.** The recorder keeps the functions each test ran in the six-hour runs on `main`, which give the cost and the false marks. They do not judge a failure: within three hours most tests run something that has changed since. So after a failure, that one test file runs once more, recorded, on the exact tree where it last passed, and the mark compares that record with the failed tree. That is the comparison step 4 decides by, and it costs about 16 files in 9 runs a day. A file that does not pass there, or cannot run there, counts as unknown. Whether a failure was repaired or unsteady is settled from the failure and its repair, before the marks are read and whatever files the test had read. Recording stops, and says so, when such a run has not ended before the next one starts. Done when at least seven days, 100 failures that a change repaired, and 300 planted faults hold no miss, with the false marks and unknowns counted. Failures whose change edited the failed test file itself are counted apart and not among the 100, because they rerun without any record of functions. A miss starts the count again after its cause is repaired.
- [ ] **4. Proofs decide.** The pull request, the landing, and `main` run what has no proof. Holds, units, and the separate shadow leave in the same change. Done when a day's last fix to `main` stands beside the day before and the first ten whole runs show each `proof_missed` with its cause.
- [ ] **5. Close the gaps.** The recorder sees child processes that start without it (388 files, 4,334 seconds). ADE scenes get proofs of their own. The product asks Git once for each fence instead of 5,548 times in one test file. Done when each is measured before and after.
- [ ] **6. Overlapping tests.** 1,619 files run no function that another file does not run. Each candidate is judged alone: plant faults in what it runs, and let it go only when others catch them all. Done when the count of judged, removed, and kept files is written, in changes reviewed on their own.

## Open to the owner

- **40 runners instead of 20.** They bring the check and the landing together from a replayed 22 minutes to 9, and from 42 to 10 while the recorder's gaps are open. They carry twice the pull requests in 14 minutes once those gaps are closed and in 24 (57 at p90) while they are open. On 20 runners that takes 179 and 281. The price of GitHub Pro was on none of the public pages read. Nothing here waits for it.
