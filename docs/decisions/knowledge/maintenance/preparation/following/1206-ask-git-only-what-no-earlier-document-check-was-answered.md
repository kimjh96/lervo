# ADR-1206: Ask Git only what no earlier document check was answered

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1173](../../cycle-observation/1173-keep-what-a-document-check-read-when-its-turn-ends.md) (the questions of a check keep what Git answered, and give way too), [ADR-0832](../../admission/0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md) (a check gives way between its questions, not only inside a scan)
Amends: [ADR-1058](../1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md), [ADR-1175](1175-judge-only-the-documents-that-changed-for-staleness.md), [ADR-1195](1195-judge-again-only-what-a-commit-touched.md) (what was kept at a commit holds for one that stands beside it)
Related: [ADR-0982](../../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (the bound of a turn)
Work records: `pli_96b92f024882e6c3e17cd0dc`, `pli_4553352f490465b70cdd824e`

## Context

On 2027-01-01 the resident's document check of this repository reached its end for the first time since its readings are kept (ADR-1173). It took 3,668 seconds, past the 20 minutes of ADR-0982, while five repositories waited. The scan took 543 of them. Three causes for the rest were confirmed in the code and on a clone of the installed view:

- **A kept reading was lost whenever the base moved.** The check runs in the knowledge store view, whose HEAD is a commit that Lervo assembles on the repository's base. When the base moves, Lervo assembles another one there. The new HEAD does not follow the old one, and what was kept of Git's histories was taken only for a commit that follows. So each move of the base had them read whole. On the clone, seven commits of the base took the Git commands of one check from 1.6 to 22.5 seconds.
- **The questions kept nothing.** For each document it asks about, a check asks Git where a missing path went, how large the changes are, and what the changed paths were before and after. It asked the same each time. A check of a repository in which nothing had changed ran 139 Git commands, most of them for its questions.
- **Only the scan gave way.** The steps after it ran to their end past the bound (the limits of ADR-1173 said so).

## Decision

### Two commits that stand beside each other

`packages/repository-knowledge/src/first-parent-changes.ts` now answers for two commits whose first-parent lines share one. It names that shared commit and every path that a commit on either side of it changed. What was kept of other paths holds at the new commit, because both sides have them as the shared commit does.

- **Author histories** (`packages/repository-knowledge/src/stored-author-history.ts`) and **staleness judgments** (`packages/repository-knowledge/src/kept-staleness-judgments.ts`) are read again only for those paths. A judgment with a finding is also made again when the new HEAD is the commit that verified its document, as it was for the HEAD it was kept at: while that commit is HEAD it is compared with nothing.
- **Latest changes** (`packages/repository-knowledge/src/stored-document-revisions.ts`) are kept with what stood before the commit's own changes. When the kept commit is replaced by another on a later base, only the base's new commits and the new commit are read.

Commits that share no first-parent line, or lie more than 512 commits apart, are read whole as before. So are the latest changes when the kept commit is more than one commit away from the shared one.

### What Git answered a question

`packages/repository-knowledge/src/question-git-history.ts` opens the cache `question-answers` for the questions of one check, and `packages/repository-knowledge/src/kept-git-answers.ts` decides what of it holds. Each answer is stored with the paths whose commits can change it. It is taken at a later commit unless a commit between the two touched one of them, a file below one, or any `.gitattributes`, which says how Git reads other files.

- `packages/repository-knowledge/src/document-freshness-joined-suspicion.ts` keeps the sizes of changes, and `packages/repository-knowledge/src/document-freshness-path-changes.ts` where a path went and what a path held at a commit. The last is kept only while Git still holds both commits: a view's commits can be pruned, and Git then answers that the path was not there.
- A path that Git takes for a pattern is asked about each time, because files of other names can match it.
- A command that failed is not an answer and is not kept.
- The authors of the documents that are asked about are kept beside the answers.

The cache follows the rules of ADR-1058: it is neither used nor written in a shallow clone, under a replacement ref, or with a grafts file, and not written when that could have changed meanwhile. A whole check drops what it did not ask.

### Where a check gives way

`packages/repository-knowledge/src/document-freshness-observation.ts` ends a check between two documents once its turn is over, and the next check goes on behind it. Two conditions come first:

1. The questions had their time on the clock that the caller gives: 60 seconds (`QUESTION_MILLISECONDS`), and twice as long after each check in a row that gave way. Without a clock, as in a check outside the resident, the questions run to their end.
2. What Git answered so far is stored. Where it cannot be, the next check would start from the same place, so this one runs to its end and does not try to store it again.

The doubling makes sure that a check ends at some time. New suspicions or commits can open the first questions again in each turn, and with the same time each turn a check would never come to the last one. The number of checks in a row that gave way is kept in the same cache. A whole check sets it back to zero, and one that failed leaves it as it was.

The steps between the scan and the questions still run to their end. What they cost follows what changed, and a check that gave way there would have to look over the repository again. The record of document lifecycles is the exception. Nothing in the check waits for it, so a turn that is over leaves it to a later one.

What a check finds does not change.

## Measurements

Measured on 2027-01-01 on the owner's Mac (18 logical cores) under its usual load, on two clones of the installed view with the same commits: the build before this decision and this one, in turns. `after a move` is the first check after the base moved by seven commits; `nothing changed` is the next check of the same commit. Findings were the same in number in every pair (79 and 82). The first round, which filled the caches, is left out.

| Check                                          | Runs each | Before: wall (median, range) | After: wall           | CPU before → after | Git commands |
| ---------------------------------------------- | --------- | ---------------------------- | --------------------- | ------------------ | ------------ |
| after a move, load 27 to 33                    | 3         | 42.3 s (34.6 to 56.3)        | 39.8 s (33.6 to 41.6) | 9.0 → 8.9 s        | 478 → 419    |
| nothing changed, load 27 to 35                 | 3         | 15.8 s (15.0 to 25.5)        | 13.6 s (9.6 to 15.5)  | 3.3 → 4.8 s        | 200 → 48     |
| nothing changed, background class, load 22, 29 | 2         | 46.7 and 96.8 s              | 31.5 and 48.6 s       | 4.7 → 4.4 s        | 193 → 40     |

The wall time of a whole check differs by less than its runs do among themselves, except at the class the resident runs at. CPU time did not fall. What did fall is the time of the questions: 3.8 to 2.0 seconds after a move, 4.0 to 0.03 seconds when nothing changed, and from 14.1 and 29.8 seconds to 0.06 and 0.15 seconds at the background class.

The other steps, as medians in milliseconds:

| Step              | After a move, before → after | Nothing changed, before → after | Background class, before → after |
| ----------------- | ---------------------------- | ------------------------------- | -------------------------------- |
| lint and its scan | 21,160 → 17,728              | 5,669 → 6,104                   | 32,692 → 31,155                  |
| lifecycle         | 8,254 → 8,796                | 4,557 → 6,053                   | not run                          |
| questions         | 3,835 → 2,046                | 4,009 → 30                      | 21,939 → 103                     |
| code names        | 3,811 → 3,634                | 756 → 388                       | 2,289 → 2,078                    |
| suspicions        | 1,824 → 2,533                | 150 → 62                        | 366 → 380                        |
| tool ownership    | 377 → 274                    | 582 → 21                        | 1,997 → 193                      |
| supersession      | 183 → 155                    | 273 → 185                       | 5,789 → 2,202                    |
| path history      | 223 → 371                    | 131 → 162                       | 1,290 → 579                      |

## Alternatives rejected

- **Keep the whole observation and hand it out while nothing changed.** It rests on HEAD, the files, two stores of answers, the policy, and the time. One of them forgotten would hide a stale document, and it saves nothing after a commit.
- **Give way after any step.** A repository with a commit in each turn would repeat its first steps and never come to the questions.
- **Give way after the first new answer.** This was built first. A reviewer showed two checks that never ended: one whose answers could not be stored, and one whose first questions opened again each turn.
- **Let the kept commit be the repository's own one under the assembled commit.** The documents of a view hold proposals that only the assembled commit has.

## Failure and privacy

No event, state, or failure code is new. The cache holds paths, commit and object names, sizes, and the names and addresses of commit authors, no text of a file. It replaces itself and does not grow with time. A cache that is absent, unreadable, or of another shape means that Git is asked. One that cannot be stored leaves its record (ADR-0838). `lervo application attention` shows it. Answers that were not stored because a history may have been cut meanwhile are not reported, and the next check asks again.

## Limits

These are known defects, not accepted costs.

- The author histories are read by groups of 256 documents, up to 512 commits each. One changed document has its group read again, and a new document moves the groups after it. After the base moved that was the largest part of Git's time on the clone. Asking for the changed documents alone could change who is found to own a document, so it is not done here. `pli_c3a141d0ee21751ae926505e` holds it.
- A turn can still pass its bound by the steps between the scan and the questions, by the time of the questions, and by the steps after the check. A check that gave way several times in a row holds its turn for 2, 4, or more minutes, and a waiting upgrade waits for it too.
- An attributes file outside the commits, such as `.git/info/attributes`, or a change of Git's rename settings is not noticed.
- A check of a repository in which nothing changed still looks over every document in the lint: 3.2 seconds of CPU time, 25 to 38 seconds of wall time at the background class. `pli_72ac7d07f5ff9f636d347691` holds it.
- These are builds in a checkout. In the installed product the number of turns past the bound, and the time of a check, before and after, are unknown until a release holds this.

## Verification

- `packages/repository-knowledge/test/document-freshness-kept-questions.test.ts`: nothing is asked again while nothing changed, only what a commit touched after one, and nothing when the tip is replaced on a later base. A check that was cut leaves its answers to the next. One whose every turn is over at once comes to its end though every question opens again each time, and one that cannot store its answers does not give way. The number of checks that gave way is counted past one that failed. Each answer is compared with a check without the cache.
- `packages/repository-knowledge-runtime/test/freshness-view-base.test.ts`: the resident gives the check its clock.
- `packages/repository-knowledge/test/stored-git-history.test.ts` and `packages/repository-knowledge/test/kept-staleness-judgments.test.ts`: a tip replaced on a later base, a longer line beside the kept one, and a line that shares no commit, each against a fresh read.
- 30 faults were planted in the changed code, one at a time. The tests missed four of them at first. Tests were added, and each of the four was then caught. After the conditions for giving way were changed, nine more were planted there, and the tests caught each.
