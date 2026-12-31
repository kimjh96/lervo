# ADR-1123: Follow a break of committed text where its agent went

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1020](../turn-judgment/1020-review-what-an-agent-answers-for-a-break-of-committed-text.md) (which breaks a turn's end asks about, where it looks, and what a `--corrected` answer is read against), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-1156](1156-judge-a-commit-where-the-turn-made-it-and-count-the-ones-no-check-looked-at.md) (a check notes the checkout for a session that committed there, not for one that only passed)
Related: [ADR-0968](../turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md), [ADR-1041](../turn-judgment/1041-tell-every-open-break-of-committed-text-in-one-denied-call.md), pli_df357e76bbf6eb5c1d0c41eb

## Context

ADR-1020 gives every told break an answer, a review, or a correction. Counted on the owner's Mac over one installed day (0.109.0 to 0.111.3, breaks told or found from 2026-12-28T18:28:40Z to 2026-12-29T18:28:40Z):

| State                               | First project (192) | Second project (248) |
| ----------------------------------- | ------------------- | -------------------- |
| corrected                           | 117                 | 108                  |
| cleared by a review                 | 28                  | 0                    |
| left for later, each under a record | 20                  | 20                   |
| gone before it was told             | 2                   | 16                   |
| answered, not reviewed / undecided  | 0 / 1               | 9 / 2                |
| `unseen`: the branch is gone        | 10                  | 3                    |
| told, no turn has ended since       | 8                   | 24                   |
| **told, turns ended elsewhere**     | 0                   | 32                   |
| **`reopened`, not told again**      | 5                   | 9                    |
| **`undelivered`**                   | 1                   | 25                   |

The last three rows, 72 breaks, had nobody left to act on them.

Cause: the record of a break belongs to a checkout, and only a hook that runs there, on the break's commit, acts on it. An agent leaves.

- **A turn ended in another folder.** Agents of the second project keep a worktree for each branch and move between them within a turn. The turn's end read the record of the folder it ended in.
- **No call came any more on the commit.** A tool call tells a new or reopened break only where the checkout stands on its commit. Once the branch was left, nothing told it.
- **A review read the branch that was left.** 26 breaks stood `reopened` at the count, of any day, after the agent had answered `--corrected`. Nearly every answer names a commit on `main` or on a later branch, often the same work rebased. The review read the old branch, where the line still stood, and upheld the break. Telling these again without a change here would have asked for the same answer for ever.

## Decision

- **A session keeps the checkouts it has breaks in.** Lervo notes the checkout when a check that the session's hook started finds a break there, and when a call of the session is denied for one. The note comes before the break is recorded or told, so a failure to note leaves the break for the next check or call. The list is host-private, in `.lervo/state/knowledge/written-sessions/`, with at most 16 checkouts a session and 256 sessions (`packages/repository-knowledge-runtime/src/owner-rule-written-sessions.ts`).
- **A turn's end looks in all of them.** Its first end asks about at most ten breaks over all checkouts, its own first. For another checkout the words name its path. `lervo knowledge rules answer <break-id>` finds the break in the record of any checkout of the project, so the agent answers from where it works (`apps/cli/src/written-break-holder.ts`). It reads its own checkout's record, then the others from the most recently changed on, and stops at the one that holds the break. After the answer, each is looked at again, and the check of its new commits and waiting answers runs there as well. A checkout with nothing left to follow leaves the list, unless its record, read again under the list's lock, has one by then.
- **A checkout that was removed is read through the main one.** Its files are gone, but the branch of the break's commit still says whether the line stands. The turn's end asks and settles by that branch, the held end says that the checkout was removed, and the review reads the rule's documents and the shown files in the main checkout (`apps/cli/src/written-checkout.ts`).
- **A turn's end tells what no call told.** It also asks about breaks that are `undelivered` or `reopened` and whose line stands. Being asked counts as being told. One whose line is gone reads as `gone_before_delivery`.
- **`--corrected <how> --in <commit>` names where the correction stands.** The review gets the file of that commit, with the commit it was read from, and is told when that commit has none. A commit that never had the line lacks it without a correction, so the review also gets the text around the place as it was first committed and whether the line ever stood in the file in that commit's history. The line is looked for whole, as the break's commit wrote it, because the same words may stand elsewhere in the file for another reason. It stood there when it still does, or when a change after the break took it out. A history that holds the break's commit and shows neither lost the line where a merge left it out, so the review is told `unknown`. Where it never did, the review looks for the same work in another form, and answers `cannot_tell` when it finds none. Only an answer that names a commit is reviewed with these added sentences; the others keep the instruction they were measured with. The command refuses a commit that Git does not find, one that wrote the break or comes before it, and one whose history has no change to the file since the break was committed (`apps/cli/src/written-correction-commit.ts`).
- **A long file is shown where the line stood.** The review gets at most 24,000 characters of a file, cut around the places of the line. When the line is gone there was no such place, and it got only the start. Now the nearest lines before and after it that the file still shares with the text the break was found in tell the place (`apps/cli/src/written-answer-sources.ts`).
- **A failure is said.** A list that cannot be read holds the turn's first end with `written_breaks_unchecked`. A look after the answer that fails writes `written_breaks_unsettled` with its kind to the hook's error output, and the next turn's end looks again.

## What the review says with the named commit

The refused `--corrected` answers of both projects were read again on 2026-12-29 with the balanced model: 50 of the 56 name a commit or `main` in their words, and that commit was given as `--in`. Six name none. Each was asked twice. There are two controls. Each answer was asked once more with the same words and the same commit name, but with the file as the break's commit wrote it, so the claim was false. And of the 943 breaks whose commit Git still has, 34 have a commit on `main` from before the break that changed the same file and never had the line; the false claim that it holds the correction was asked twice for each.

| The file given                                          | Answers | No break | Break | Cannot tell |
| ------------------------------------------------------- | ------- | -------- | ----- | ----------- |
| in the named commit, the line gone                      | 38      | 33       | 0     | 5           |
| in the named commit, the line still there               | 12      | 1        | 11    | 0           |
| as the break's commit wrote it (the claim is false)     | 50      | 0        | 50    | 0           |
| in an older commit that never had it (false), 1st round | 34      | 3        | 5     | 26          |
| the same, 2nd round                                     | 34      | 2        | 7     | 25          |

Both rounds gave the same counts for the first two rows. Of the 26 answers that still stood `reopened`, 23 are read as no break, one as a break, and two as not to be told, since what they changed is in other files that the answers did not show. A call took 5.9 s at the median and 12.3 s at p95; no agent waits for it.

Before 2026-12-30 the history was read by the quoted words alone, and as `stood` wherever the break's commit was an ancestor. Two scenes showed why that is too wide: the same words in a comment that came and went, and a merge with the strategy `ours` that dropped the line. Now the whole line is looked for in every change to the file since the break. Searching the changes for the line itself (`git log -S`) is not enough: it passes over a change that only added words to the line, so a line that was grown first and taken out later read as `unknown`. Reading them all gives the same history as before for all 84 answers above (50 and 34), in about 50 ms at the median, 182 to 237 ms at p95, and at most 480 ms (three rounds on 2026-12-30 at a load of about 40 on the Mac). Only the review of an answer waits for it, never an agent.

The command stands before the review. It refuses all 34 older commits. Of the 50 answers it refuses 5: two whose line still stands, and three that name the commit a throwaway commit was made on, which the review could not tell either. It refuses none of the 33 corrections that the review read as no break.

Three earlier forms of the review were tried on these answers:

- With no file given for a commit that has none, 10 of 16 such claims were read as no break.
- With only the start of a long file, 5 of the 38 could not be told in one round and 6 in the other.
- Without the text as first committed and the line's history, 37 of the 38 were read as no break, but so were 15 of the 34 false claims, asked once each. The change gives up one correction that the command accepts, and the three it refuses.

## What the hooks wait for

Measured on 2026-12-29 at a load of 37 on the Mac, on a copy of the first project's records (20 live checkouts, 432 breaks) with 255 other sessions listed, 40 turn ends each, in turn with the code before this change. Milliseconds at p50 / p95 / max:

| The session has breaks to follow in | Before the turn's answer | After it          |
| ----------------------------------- | ------------------------ | ----------------- |
| no checkout, before this change     | 0 / 3 / 29               | 0 / 5 / 67        |
| no checkout                         | 0 / 4 / 11               | 0 / 4 / 28        |
| one other, nothing to ask           | 1 / 7 / 11               | 56 / 100 / 110    |
| three others                        | 244 / 386 / 2,862        | 255 / 355 / 547   |
| sixteen others                      | 383 / 635 / 1,322        | 459 / 646 / 1,225 |

The ask keeps its bound of 2 seconds over all checkouts. One of the 40 ends with three others passed it and said `written_breaks_unchecked`. Only an end that has something to ask pays, and tool calls pay nothing new but the note beside a denial.

## Rejected alternatives

- **Looking in every record of the project.** Up to 256 files would be read at each turn's end, and an agent would be asked about lines of others.
- **Telling a break at any tool call of its session.** Each call would then ask Git about branches that are not checked out. The turn's end has the time, and comes once.
- **Reading `main` for every `--corrected`.** A correction can stand on a branch that is not merged yet, and `main` can lack a line that never got there. The agent knows the commit.
- **Reading a commit out of the answer's words.** Several answers name more than one, and a pattern over prose would choose between them.

## Side effects

- The review reads the named commit only. A commit whose file does the same work in a form that keeps the rule reads as corrected, while the branch that was left still holds the line. When that branch is merged, its commits are not judged again. A false claim that names a commit from after the break, which changed the file for another reason, passes the command and meets the review alone; the 34 above are that case for the review.
- A line that a change added to a history without the break's commit, and that a merge then left out, reads as `never_stood`. The review then asks for the same work in another form.
- A break found in a checkout that was removed before this release is on no session's list, so no turn's end asks about it. On 2026-12-29 the second project had 184 such open breaks, 92 of them with the line still on their branch, and the first had none. `lervo knowledge rules violations` counts them, and an answer by ID now reaches them.
- A break stays with the session that found or was told of it. When that session is closed for good, only turns that end in the checkout itself ask again.
- A branch given up for good, whose line still stands, is asked about until it is answered. `--not-a-break` does not fit it; `--later` or `--corrected --in` does.
- A break told by a release before this one is followed only in its checkout, until a call there is denied again.
- A session with breaks in more than 16 checkouts stops looking in the one it noted first. That checkout's record and `lervo knowledge rules violations` still hold them.
- An earlier release ignores the named commit and reviews such an answer on the break's own branch.
- Not measured in the installed product yet: pli_df357e76bbf6eb5c1d0c41eb counts the same rows again over a day after the install.
