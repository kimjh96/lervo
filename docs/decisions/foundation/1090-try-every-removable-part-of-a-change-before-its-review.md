# ADR-1090: Try every removable part of a change before its review

Status: `accepted`
Decision date: 2026-12-29
Related: [pull request contract](../../foundation/pull-request-contract.md); [repository script architecture](../../architecture/repository-scripts.md); `pli_c28157077bbbea4706aeb2f3`, `pli_d7b31e581d5509b99a513c6d`

## Context

Reviewers send work back for mistakes the author already holds a lesson about. Of 266 such reasons judged, 193 (72.6%) repeated an earlier lesson of the same author. The lessons were delivered, so the question was why they did not help.

- **The act was done, but elsewhere.** For 58 repeated mistakes, the author's own session was searched for the act the lesson asks for. In 29 the author had done it on other places of the same change, in 20 not at all, in 5 on the very place, and 4 could not be told. A second reader took 24 of the 58 by hand and found 11 on other places, 9 on the very place, and 4 not done.
- **Most of these acts can be listed.** The act missed most often is "break each line and see a test fail". One model run named it in 113 of 416 reasons. Authors seeded faults by hand in the lines they thought of, and reviewers found the ones they had not.
- **Checking a sentence leaks differently.** The second reader found 10 reasons about a claim in text. In 7 of them the author had tested that very sentence and had missed the case in which it is false.

Both readings have one reader each, and the 24 come from 14 reviews. They show where to look, not exact shares.

## Decision

1. **`node scripts/quality/untried-parts.mjs` lists what an author would otherwise have to think of.** It takes the lines the branch changed since `--base` (default `origin/main`), finds every part of them that can be taken out alone, takes each out, and runs the tests of that file. It prints the parts no test noticed.
2. **It judges nothing.** It always exits 0 when it ran, and no hook or CI job runs it. A part may be left for a good reason, such as a line that only saves time. The author reads the list and adds a test, removes the part, or gives the reason.
3. **The parts come from the syntax tree, by kind of edit.** A statement, a call, an argument, one side of a condition, one arm of a choice, or an element is left out. There is no list of files, names, or known mistakes.
4. **Nothing in the checkout is written.** One kept Vitest process loads the changed text in place of the file's. The run stops when the checkout changes under it.
5. **Every part ends in one stated outcome.** A test noticed it, no test did, the tests did not end, or the run gave no answer. Parts not tried and tests not run are counted with their reason, never as noticed. Each test file first runs with nothing taken out; one that fails so, or never loads the file, cannot tell a missing part and is set aside by name.
6. **It is bounded.** It takes 20 minutes at most unless `--minutes` says otherwise, runs one test file at a time at a low priority, and shares the time among the files by their parts. For each part the fastest test file runs first, and the others run only while none noticed. A run that takes five times as long as the unchanged one, and at least a minute, is ended. The tests run in a process group of their own, which ends with the process that asked, also when that one is killed: before, three tests that looped ran on after a killed trial (`pli_96b33a1125238fef8f46160b`).
7. **The pull request says what came of it.** Verification gives the parts tried, left, and not tried, and the reason for each part left.
8. **A claim is checked by looking for the case that breaks it.** For each changed sentence that states without an exception what happens, what does not happen, or what stays the same, or that gives a number, Verification names the case that would make it false and how the author looked for it. The meaning of the sentence decides, not its words: "an entry with the same two values was not written, replaced or moved" is such a claim, although it holds no "never" or "every". Its author had tested that very sentence and missed the replaced parent folder. This is a question to the author. No program can list these cases.

## What it does not see

- Code a test starts as a separate process, and code it loads from a built `dist`. Vitest loads neither, so such a part shows as left although a test may cover it.
- A part whose loss only the type checker reports. It shows as left.
- Tests past the 12 that are closest to the file. The report counts them.
- Tests that load the file and pass or fail by chance. A chance failure shows as noticed.
- Files Git does not track yet. The report names them.
- Whether a value is right. It takes parts out and does not change a number or swap an operator.

## Rejected alternatives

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
- The last 60 merged pull requests had 125 parts at the median, 1,063 at the third quartile, and 6,122 at most. At 4 to 6 seconds a part, a median change fits in 20 minutes and a large one does not. The report then says how many were not tried.

How much more an author writes to answer decision 8 is not measured.

Whether this lowers the share of repeated mistakes is unknown. The same judge measures it again after the change is on main and in use, for faults and for claims apart.

## Consequences

- An author spends minutes of machine time before a review instead of a round of review after it.
- A pull request states a count that a reviewer can repeat with one command.
- The tests of a changed file run once for every part, so a file with slow tests gets fewer parts tried in the same time.
