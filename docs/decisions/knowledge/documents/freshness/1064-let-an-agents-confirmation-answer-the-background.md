# ADR-1064: Let an agent's confirmation answer the background

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (sections 4 and 7: which store answers a queued suspicion, and what a confirmation records), [ADR-0887](0887-compare-trees-in-the-resident-check.md) (point 2: where the commits a turn end checked are read), [ADR-0940](0940-keep-a-settled-suspicion-settled-when-its-set-is-dropped.md) (an answer is also written into the entry that asks)
Related: [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)

## Context

The resident check and the freshness stage run in the knowledge store view and keep their suspicions there. The commit gate, the turn end, and `lervo knowledge freshness confirm` keep theirs in the checkout. Nothing read both. The background therefore asked about documents an agent had already confirmed, and checked again every commit a turn end had checked.

A read-only count on 2026-12-28 in this repository found 439 confirmed and 139 updated entries in the checkout's store and none in the view's, which held 2,601 queued ones. At least 32 of 91 findings had been answered, with nothing changed since.

Reading the two stores as one is not enough. The newest entry that decides a document wins, so a confirmation about one target would hide a question about another. On the same data that rule hid 13 of 100 findings, and 9 of them for a confirmation about another target.

## Decision

1. **A confirmation records what it saw.** Beside the document's hash, `confirm` records each path behind the suspicion's reasons with one digest of the files at or below it (`confirmedPaths`). The digest covers paths and Git blobs of the working tree, so it equals that of the commit that later holds the same content, on any branch.
2. **Content decides, not time.** A confirmation answers a queued reason when the document has the confirmed bytes at HEAD and every path the reason names has the confirmed digest there. A question recorded after the confirmation is answered too. A path below a confirmed directory is covered by it.
3. **Each reason is answered alone.** An answered reason carries `answeredAt` and is no longer asked. The entry's other reasons stay open. An entry with no actionable reason left becomes `confirmed`.
4. **The answer is kept with the question.** The cycle writes the mark into the store that asks, because the confirmation leaves its own store after a few days.
5. **Checked commits come from both stores.** The resident leaves out the commits any turn end of the checkout checked.
6. **What a turn left open is still asked.** Because the resident skips those commits, the queue also reads the checkout's turn-end entries that are open after 24 hours. They count once HEAD reaches the turn's commit and a path they name differs from before the turn.

`document-freshness-answers.ts` owns what a confirmation answers, `document-freshness-landed-turns.ts` which turns landed, `document-freshness-path-state.ts` the digests, and `document-freshness-unanswered.ts` the reading and keeping.

## States, privacy, and failure meaning

The queue's health has a new field `answers`, which `lervo knowledge freshness status` shows, a failure with its code, its meaning, and what follows:

| Value                    | Meaning                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `read`                   | The queue left out what the confirmations answer.                                                            |
| `agent_store_unreadable` | The checkout's store could not be read. Its answers and open entries are missing.                            |
| `undecided`              | Git could not say what the paths hold or which turns landed. Every question of the background's store stays. |
| `not_kept`               | The answers hold for this cycle but could not be written. The next cycle decides them again.                 |

`agent_store_unreadable` and `undecided` make the observation incomplete, so a finding missing from it is not taken as resolved. A state an older version wrote has no `answers`, and the status then says nothing about it. `confirmedPaths` and `answeredAt` are additive and hold paths, digests, and times, never file text. When Git cannot give the digests, the confirmation is recorded with `confirmedPaths: null` and answers no later question. `confirm` then prints `confirmed_paths_unreadable` with what it means, and its JSON result has `confirmedPaths: "unreadable"` instead of `"recorded"`.

## Alternatives rejected

- **Put both in one store.** The view's own questions and the agents' answers would compete under the rule that the newest entry wins, which hides open questions as counted above.
- **Compare the confirmation's time with commit times.** A confirmation comes before its commit, and a merge or rebase moves commit times.
- **Mark the whole document confirmed.** It would answer questions nobody looked at.

## Consequences

- In a replay on copies of the stores of 2026-12-28, the findings of this repository went from 100 to 79 and no new one appeared; those of the axli repository stayed at 12. The recorded confirmations have no digests, so the replay rebuilt them from Git history: a path counted as unchanged when its last commit was no later than 10 minutes after the confirmation. The counts show what such confirmations would answer, not what an installed release did.
- With the stores as recorded, without digests, the counts stayed at 100 and 12.
- One observation on the copy took 22.2 seconds before and 17.5 to 20.2 after for this repository, and 4.7 before and 4.6 to 4.7 after for axli, one run each on a busy host. That shows no slowdown and proves no gain. Finding the landed turns took 58 ms and 38 ms.

## Limits

- A confirmation an older version recorded answers nothing. Findings open at the upgrade leave the queue only by a new confirmation, an update, or the stage's own judgment.
- A reason that names no path, such as a removed command, is always asked.
- A parallel branch that changes any file of a confirmed directory makes the question open again.
- Questions the resident recorded before the upgrade are not checked against the commits a turn end checked.
- `suspects` and `confirm` still read only the checkout's store, so they do not list the resident's questions.
- Fewer findings do not show that the remaining documents are right. Whether Lervo finds the stale ones is a separate question.

## Verification

- `packages/repository-knowledge/test/document-freshness-answers.test.ts`: a checkout and its view, answers before and after a commit, changed targets and directories, several targets, removed targets, dropped confirmations, landed and unlanded turns, and each value of `answers`.
- `packages/repository-knowledge-runtime/test/freshness-view-base.test.ts`: the stage names the checkout.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line, and its absence for an older state.
- Not measured yet: the share of answered findings under an installed release.
