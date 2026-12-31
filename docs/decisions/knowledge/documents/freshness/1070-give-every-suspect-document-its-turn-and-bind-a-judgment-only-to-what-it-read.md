# ADR-1070: Give every suspect document its turn and bind a judgment only to what it read

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (the order of findings), [ADR-0494](../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (128 examined entries and 16 changed files), [ADR-0943](0943-depend-on-a-referenced-directory-existing-not-on-its-content.md) (decision 3: a referenced file stays bound to its bytes), [ADR-1025](1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (decision 4: one finding per reserved turn), [ADR-0791](0791-carry-answered-freshness-pages-across-days.md) (what one finding may spend in a day), [ADR-0972](0972-keep-answered-freshness-pages-when-the-next-call-waits.md) (decision 4: a change of any linked file ends a candidate)
Amended by: [ADR-1125](answers/1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (a joined question makes way for a smaller one before its evidence is read a second time), [ADR-1134](answers/1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (decision 5: a larger folder is told by a list)
Amended by: [ADR-1119](answers/1119-give-a-repeated-document-question-the-change-and-the-reviewers-reason.md)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0721](0721-read-a-findings-evidence-pages-in-one-cycle.md), [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md), [ADR-1066](1066-ask-about-a-document-that-states-a-removed-code-name.md), `pli_09464ea8`

## Context

Between 2026-12-20 and 2026-12-28 the background applied none of the 25 content corrections it wrote for this repository. Four causes were found in the stored cycles, candidates, and code:

- **One document kept the front of the queue.** The order was class, then age, and nothing remembered that a document had its turn. Each change of a connected path made a new finding with new attempts. In `axli`, `docs/corrections.md` took about 50 of 60 deferrals between 12-25 and 12-28. In this repository, `watch-and-cleanup.md` was written six times from 12-26 on, while 95 to 99 findings waited behind it.
- **A finding with more than 16 changed files could never be judged.**
- **A path that may not be read withheld the whole finding.** One link to such a path left the finding without a dependency witness, and the reason was lost. A changed path below `.lervo/` did the same, though every one seen was a tracked, reviewed file, such as `.lervo/knowledge/policy.yaml`.
- **A judgment fell with files it never read.** The witness held the bytes of every linked file. `cycle-cost.md` was committed 12 times from 12-25 on, and each commit discarded a correct answer about the document that links it.

## Decision

1. **Turns come before class.** Work that was begun and not finished comes first, once a UTC day: pages that wait for their rest, or a rejected answer that is asked once more. Then come documents that had no turn, then the one whose turn was longest ago. Among equals the order of ADR-0463 stands.
2. **A document had its turn** when a call was spent on it, or when its evidence stayed unavailable after the second attempt. The cycle state keeps the last turn of 512 documents.
3. **A finding that asks nothing gives its slot to the next one**, for at most 20 seconds a cycle. A cycle still makes no more calls than before.
4. **A document of many pages leaves room.** While others wait, the pages after its first request leave them two requests of the day's budget.
5. **Up to 256 changed files are evidence**, as many as one witness binds. Only files that may be read count. A bundle holds 64 KiB of evidence as before, and 4 KiB for each changed path and removed name when that is more, so more files become more pages. The bounds of a path and of a request stand.
6. **A judgment is bound to what it read.** Changed paths and cited evidence stay bound to their exact objects. A file the document only links is listed in `references`. Its later edits do not discard a draft or a review under way, but the file must still be a file.
7. **A settled answer still ends when a linked file changes.** Settlement compares the object in `references` too, so the staleness report comes back as before.
8. **A linked path that may not be read is named in `unread`.** It is neither read nor bound.
9. **Reviewed files below the repository's own `.lervo/` are evidence.** The state and data of a checkout, records that the Lervo store holds, and any `.lervo` further down stay barred.
10. **Missing evidence says why.** Each recovery keeps `gaps[]`, a reason and a path, and `lervo knowledge freshness status` counts the reasons.
11. **An uncommitted edit only delays a finding.** The evidence is what HEAD holds, so a judged file with an uncommitted edit withholds the request, and after the second attempt the finding rests with `dependency_edited_in_checkout`. When none of the recorded paths is edited any more, the recovery is dropped and the finding is asked again.
12. **A file whose name says that it may hold secrets is never sent.** The scanner already leaves out names such as `.env`, `server.pem`, and any with `secret`, `credential`, or `token`. The evidence now leaves out the same files, a moved file under both its names. A folder is not judged by its name, only the files in it, and its witness counts the ones left out in `unread`. A document that no evidence may hold, because of such a name or because its path marks a private or security note, a log, or an agent tool's own file, is not judged at all, because its own text would be sent. An open candidate from an earlier version that stands on such a file is superseded before its review.

The recovery key gains `lervo.document-freshness.evidence-gaps.v1`, so a finding that was given up is tried once more.

`packages/repository-knowledge/src/document-freshness-priority.ts` owns the order, `packages/repository-knowledge-runtime/src/freshness-turns.ts` the turns and the shares, `packages/repository-knowledge-runtime/src/freshness-evidence-gap.ts` the reasons, `packages/repository-knowledge/src/document-freshness-assessment.ts` the witness, and `packages/repository-knowledge/src/document-freshness-evidence-path.ts` which paths may be read.

## States, privacy, and failure meaning

All fields are additive. None holds document text.

| Reason                                | Meaning                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `document_not_readable`               | The document's own name or folder bars its text from evidence. Its text is never sent.          |
| `changed_path_not_readable`           | A changed path is private, a possible secret, or a store record. Its change is never sent.      |
| `too_many_changed_paths`              | More than 256 readable changed files.                                                           |
| `directory_without_verified_revision` | A changed directory has no verified revision to list its changes from.                          |
| `changed_path_unreadable`             | Git did not answer for the path.                                                                |
| `changed_path_not_file_or_directory`  | Git holds a link or a submodule at the path or below it. It is never read.                      |
| `too_many_dependency_paths`           | Changed, cited, and linked paths together are more than 256.                                    |
| `dependencies_unreadable`             | Git did not answer while the dependencies were bound.                                           |
| `dependency_not_file_or_directory`    | Git holds a link or a submodule at a changed, cited, or linked path.                            |
| `knowledge_policy_unreadable`         | The knowledge policy the judgment is bound to could not be read.                                |
| `dependency_edited_in_checkout`       | The checkout holds an uncommitted edit at the path. The finding is asked again once it is gone. |
| `dependency_moved_on`                 | HEAD, the policy, or a cited file is no longer what was bound.                                  |

## Alternatives

- **Raise the daily budget or admit more findings.** The first document would still take the front every day.
- **Pass over a safety finding that keeps changing.** It would never be judged. Now it waits its turn.
- **Leave linked files out of the witness.** A linked file that changed would no longer raise the staleness report of a settled document.
- **Bar every path below `.lervo/` and drop it from the evidence.** The provider would judge a document about the policy without seeing the policy change.

## Consequences

- A new safety finding on a document that just had a turn waits behind documents that had none.
- More evidence means more pages and calls for some findings, spread over days as in ADR-0791.
- An answer that was rejected is asked again on the next day at the earliest while others wait.

## Limits

- Of the 142 findings measured below, 17 are still not asked. In `lervo`, 6 are over the request's token bound, 5 are cut although they are under it, 1 with 47 changed files stays incomplete, and 3 changed only store records. In `axli`, 1 is over the bound and 1 has more than 256 dependency paths. `pli_37090591cee800fa4fe2753f` takes up the 14 that are not store records.
- A changed directory that holds only store records stays unavailable, on purpose.
- A finding with a changed file that decision 12 bars is not asked, also when the name only sounds like a secret. Of the 142 findings, that is 1: `ade-visual-language.md`, for `packages/design-tokens/tokens.json`. The table under Verification was measured before decision 12.
- Such a document is not judged. `lervo knowledge freshness status` names those documents by the same condition and says which can be renamed. This repository had four on 2026-12-29 and renamed them, because they held neither a secret nor a private note; `axli` had none. Records below `decisions/` keep their exemption in the scanner's list.
- Decision 12 goes by name. A secret written into a file with an ordinary name is sent.
- An `unread` path is not bound, so a judgment does not settle the staleness report about that path.
- An older installed version ignores `references`. It may keep a settled answer although a linked file changed.
- A linked symbolic link or submodule leaves the finding with `dependency_not_file_or_directory`. None was seen.
- An answer and its review may still run in cycles hours apart.
- How many corrections are applied in a day is not known until one day is measured on an installed build.

## Verification

The same findings were prepared with the code before and after, from the stored views of 2026-12-28, without a provider call:

| Repository | Findings | Request ready before | Request ready after |
| ---------- | -------: | -------------------: | ------------------: |
| `lervo`    |      128 |                   76 |                 113 |
| `axli`     |       14 |                   10 |                  12 |

No finding that was ready before is not ready now.

- `packages/repository-knowledge/test/document-freshness-priority.test.ts`: the order and the turns.
- `packages/repository-knowledge/test/document-freshness-evidence-path.test.ts`: which paths may be read.
- `packages/repository-knowledge-runtime/test/freshness-turns.test.ts`: the passed slot, its time limit, the kept share, and the recorded turns.
- `packages/repository-knowledge-runtime/test/freshness-evidence-gaps.test.ts`: 256 and 257 files, linked files that change, `unread`, each named gap, secret names, uncommitted edits, and a safety document that changes every cycle and does not hold up another.
- `packages/repository-knowledge-runtime/test/freshness-preparation.test.ts`: with one call a turn, a finding settles although a linked document changes between turns. It does not settle when a changed source does.
