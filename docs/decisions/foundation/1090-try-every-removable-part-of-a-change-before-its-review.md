# ADR-1090: Try every removable part of a change before its review

Status: `accepted`
Decision date: 2026-12-29
Related: [pull request contract](../../foundation/pull-request-contract.md); [repository script architecture](../../architecture/repository-scripts.md); `pli_c28157077bbbea4706aeb2f3`, `pli_d7b31e581d5509b99a513c6d`, `pli_c829a422ccf612fee5fcb9c3`; [ADR-1142](../operations/services/test-reuse/1142-repeat-tests-on-ci-only-while-few-checks-wait.md)

## Context

Reviewers send work back for mistakes the author already holds a lesson about. Of 266 such reasons judged, 193 (72.6%) repeated an earlier lesson of the same author. The lessons were delivered, so the question was why they did not help.

- **The act was done, but elsewhere.** For 58 repeated mistakes, the author's own session was searched for the act the lesson asks for. In 29 the author had done it on other places of the same change, in 20 not at all, in 5 on the very place, and 4 could not be told. A second reader took 24 of the 58 by hand and found 11 on other places, 9 on the very place, and 4 not done.
- **Most of these acts can be listed.** The act missed most often is "break each line and see a test fail". One model run named it in 113 of 416 reasons. Authors seeded faults by hand in the lines they thought of, and reviewers found the ones they had not.
- **Checking a sentence leaks differently.** The second reader found 10 reasons about a claim in text. In 7 of them the author had tested that very sentence and had missed the case in which it is false.

Both readings have one reader each, and the 24 come from 14 reviews. They show where to look, not exact shares.

## Decision

1. **`node scripts/quality/untried-parts.mjs` lists what an author would otherwise have to think of.** It takes the lines the branch changed since `--base` (default `origin/main`), finds every part of them that can be taken out alone, takes each out, and runs the tests of that file. It prints the parts no test noticed.
2. **It judges nothing.** It always exits 0 when it ran, and no hook or check of a pull request runs it. A part may be left for a good reason, such as a line that only saves time. The author reads the list and adds a test, removes the part, or gives the reason.
3. **The parts come from the syntax tree, by kind of edit.** A statement, a call, an argument, one side of a condition, one arm of a choice, or an element is left out. There is no list of files, names, or known mistakes.
4. **It runs on a copy, and the system keeps it there.** Code with a part missing may do anything: without its `cwd`, one test's `git clean -fdx` ran in the author's checkout. So the program first copies the checkout, uncommitted changes included, and starts the tests under macOS's `sandbox-exec`. The system then lets them write in one temporary folder, signal only processes started there, and connect only to this computer. The copy itself cannot be written either, so every part meets the same files, and edits the author makes meanwhile change nothing. One kept Vitest process loads the changed text in place of the file's. Where a trial write shows that the system does not confine, the program runs no test and exits with `untried_parts_not_confined`.
5. **Every part ends in one stated outcome.** A test noticed it, no test did, the tests did not end, or the run gave no answer. Parts not tried and tests not run are counted with their reason, never as noticed. Each test file first runs with nothing taken out; one that fails so, or never loads the file, cannot tell a missing part and is set aside by name. A part without which the file is no program counts as unknown, since every test would fail. When a file's parts are done, each test that noticed one runs once more with nothing taken out; if it now fails, what it noticed counts as unknown.
6. **It is bounded.** It starts no new part after 20 minutes, or after `--minutes`; the last one and the runs that confirm it can take it past that (6.8 minutes for a limit of 6), runs one test file at a time at a low priority, and shares the time among the files by their parts. For each part the fastest test file runs first, and the others run only while none noticed. A run that takes five times as long as the unchanged one, and at least a minute, is ended. The tests run in a process group of their own, which ends with the process that asked, also when that one is killed: before, three tests that looped ran on after a killed trial (`pli_96b33a1125238fef8f46160b`).
7. **The pull request says what came of it.** Verification gives the parts tried, left, and not tried, and the reason for each part left.
8. **A claim is checked by looking for the case that breaks it.** For each changed sentence that states without an exception what happens, what does not happen, or what stays the same, or that gives a number, Verification names the case that would make it false and how the author looked for it. The meaning of the sentence decides, not its words: "an entry with the same two values was not written, replaced or moved" is such a claim, although it holds no "never" or "every". Its author had tested that very sentence and missed the replaced parent folder. This is a question to the author. No program can list these cases.
9. **It runs on CI unless `--here` is given.** The command sends the checkout to the workflow of [ADR-1142](../operations/services/test-reuse/1142-repeat-tests-on-ci-only-while-few-checks-wait.md) and waits for its turn there; the runner starts the same program with `--here`, so the parts, the tests, and the limits are the same. The asking checkout finds the commit its change starts from and names it with `--since`; the runner has the branch as it was pushed, so one it looked for itself could be older than a merge that is not pushed, and `main`'s files would count as the branch's. On this Mac it ran 96 times and about 368 minutes in the day to 2026-12-31 12:50 KST, and its two folders came in more rounds of the file event service than any other test folder in an hour that was sampled. A guide alone did not move work: in the first day of the command that repeats tests, CI was asked 3 times. When no turn comes within 60 minutes, or `--within`, it ends as `untried_parts_not_started`, says that nothing was tried, and names `--here`. It never falls back by itself, so the author knows where it ran.

## What it does not see

- Code a test starts as a separate process, and code it loads from a built `dist`. Vitest loads neither, so such a part shows as left although a test may cover it.
- A part whose loss only the type checker reports. It shows as left.
- Tests past the 12 that are closest to the file. The report counts them.
- Tests that load the file and pass or fail by chance. A chance failure shows as noticed.
- Files Git does not track yet. The report names them.
- Tests that need what decision 4 denies: a write outside the temporary folder, the network, another program's service, or a sandbox of their own. They fail with nothing taken out and are set aside by name. A schema change is one case: the validators under `packages/schemas/dist` have to be generated before, as any other test run does.
- Kinds of parts that are not taken out: a variable's declaration, a returned value, a default value, the arguments of `new`, and the body of a loop.
- Whether a value is right. It takes parts out and does not change a number or swap an operator.

## What it can still touch

- Processor time and memory. A test that starts a process in a group of its own can leave it running; it stays confined.
- Servers that listen on this computer. A test cannot be kept from them without keeping it from its own.
- It reads whatever the author can read. It cannot send it off the computer.
- A program killed with `SIGKILL`, or stopped while it still copies, can leave its copy in the temporary directory until the next test run or trial on this computer starts, which removes the folders of runs that have ended.
- The priority of the user's other programs, which it can lower.

Only macOS has `sandbox-exec`, so the program runs nowhere else, and its CI runner is a Mac, too. Apple marks it as deprecated; if it goes, the trial write fails and the program refuses.

## Rejected alternatives

- **Naming the commands or calls that may not run.** The list would grow with each way around it.
- **Stopping when the checkout changes.** This is what the first version did. Git's status does not show an edit to a file that is already modified, nor ignored files, so 47 of 60 parts counted as noticed after such an edit.

- **Stronger or repeated lesson text.** The lesson had arrived, and the act was done in half the cases. What was missing was the list of places.
- **A gate before the push or in CI.** Some parts are rightly left, so a gate would need a list of exceptions that grows with every change.
- **A general mutation testing tool.** StrykerJS changes operators and values, and by its documentation leaves out neither single statements nor single arguments, which reviewers here found missing tests for. It was not tried on this repository.
- **Asking a model which places were missed.** It would add a call to every change, and the parts can be computed.

## Evidence

All figures are from a developer Mac that ran other work (load average 9 to 28 where it was noted), one run each.

| Change                                                                                       | Parts tried | Noticed | Left |     Time |
| -------------------------------------------------------------------------------------------- | ----------: | ------: | ---: | -------: |
| `agent-memory-failed-checks.ts`, after two reviews and 152 faults seeded by hand (prototype) |          48 |      46 |    2 |  4.1 min |
| The ground files of `agent-memory`, before their review (prototype)                          |          84 |      73 |   11 |  8.6 min |
| The same ground files, after four tests were added                                           |          79 |      75 |    4 |  7.9 min |
| The program's own eight files, with `--minutes 30`                                           |         899 |     874 |   25 | 30.3 min |

- The two parts left in the first row were one real gap, which now has a test.
- Of the 11 in the second row, 8 had no test: a removed file and a new one, an entry older than the branch, the room the shown lines share, and an entry that names other words than before. The 4 of the third row are two that mean the same without the part and two that only read more files for the same answer.
- The program's own files had 992 parts; the 93 not tried are `parts-trial-child.mjs`, which runs only in a process of its own. Of the 25 left, 2 were real gaps in how a branch's changes are read (a renamed file, and coloured output that the owner's Git settings ask for) and got tests. 5 were code nothing used and are gone. 8 are the four lines that end a wait: their test starts a separate process, and it failed for each line when that line was taken out of the file itself. 10 mean the same without the part in every case the author found; one of these, the kind of signal that ends a run, would matter only to a test that catches the milder one.
- The last 60 merged pull requests had 125 parts at the median, 1,063 at the third quartile, and 6,122 at most. At 4 to 6 seconds a part, a median change fits in 20 minutes and a large one does not. On a busier Mac (load average 35 to 52) a reviewer had 12 of 191 parts of one file tried in 6 minutes, and none of 23 of another in 1.5. The report then says how many were not tried.

How much more an author writes to answer decision 8 is not measured.

The rows above are from the first version, before the copy and the sandbox. In the second version, seven scenes of a missing part that had cleaned the checkout, ended another process, written in the home directory, or counted a syntax error or an edit as noticed left all of these alone and counted right. Of 55,534 parts in 489 source files of this repository, none leaves a text that is no program; before, 137 of 63,321 did.

The second version was also tried on its own files, one run each. Of `changed-parts.mjs`, all 298 parts were tried; of `parts-trial.mjs`, 75 of 283 in the time given. Of these 373, 362 were noticed and 11 left: compiler options that nothing needed, which are gone, and values equal to a default. Of `checkout-copy.mjs`, 123 of 148 parts were tried, 100 noticed and 23 left. Two of the 23 were real gaps and got tests: ignored files whose names differ only in their ending, and a tracked file deleted from the checkout. Others were code nothing needed and are gone. `confined-process.mjs` and `untried-parts.mjs` cannot be tried this way, because a sandbox cannot start another. The 13 rules of the sandbox were taken out by hand instead: 9 were noticed, 2 were needed and got a test, and 2 repeated another rule and are gone.

### Outcome, measured 2026-12-31

**The share of repeated mistakes did not fall.** The same judge read every reason with text given from 2026-12-28T02:50Z to 2026-12-31T04:10Z. The program reached main on 2026-12-29T12:33Z.

| Reasons that repeat an earlier lesson | Baseline        | Before, 34 hours | After, 40 hours |
| ------------------------------------- | --------------- | ---------------- | --------------- |
| All                                   | 193/266 (72.6%) | 59/100 (59.0%)   | 86/120 (71.7%)  |
| With a fault                          | 160/266 (60.2%) | 52/100 (52.0%)   | 68/120 (56.7%)  |
| With an untrue claim                  | 61/266 (22.9%)  | 14/100 (14.0%)   | 29/120 (24.2%)  |
| With a line no test holds             | 47/266 (17.7%)  | 4/100 (4.0%)     | 7/120 (5.8%)    |

A reason can hold a fault and a claim. The 95% interval of the 71.7% is 63.0% to 79.0%. The judge left none unknown; 3 reasons before and none after had no text to judge. Judging the same reasons twice moves the share by about one point.

- A line no test holds, which is what the program looks for, is repeated less than in the baseline. It was already so before the program was on main, so the fall is not shown to come from it.
- Of the 120, 94 came to an author who had run the program in the 12 hours before, on this or another branch: 71 repeated (75.5%). Of the other 26, 15 did (57.7%). Who ran it was not chosen by chance and the groups are small, so whether the program helps or harms is unknown.
- Repeats with an untrue claim rose from 14.0% to 24.2%, near the baseline's 22.9%. Decision 8 was meant to lower them, and nothing here shows that it did.
- In none of the 86 repeats did the earlier lesson name the act that would have prevented it. It was the same in 192 of the 193 of the baseline. The lessons say what was wrong, not what to do.

The program stays: it holds nothing up, and in each of the three changes of the first table it found at least one line that had no test. It goes when the parts it left held no real gap in 20 changes in a row, read from the counts that decision 7 puts in each pull request. The shares above cannot decide it: only 7 of 120 reasons were about a line no test holds.

## Consequences

- An author spends minutes of machine time before a review instead of a round of review after it. On CI those minutes come after a wait for the turn, which ADR-1142 bounds.
- How many parts a runner tries in 20 minutes beside this Mac is not measured yet. The work record `pli_c829a422ccf612fee5fcb9c3` holds that and the runs left on this Mac.
- A pull request states a count that a reviewer can repeat with one command.
- The tests of a changed file run once for every part, so a file with slow tests gets fewer parts tried in the same time.
