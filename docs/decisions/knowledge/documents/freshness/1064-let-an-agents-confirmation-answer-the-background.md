# ADR-1064: Let an agent's confirmation answer the background

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (sections 4 and 7: which store answers a queued suspicion, and what a confirmation records), [ADR-0940](0940-keep-a-settled-suspicion-settled-when-its-set-is-dropped.md) (an answer is also written into the entry that asks), [ADR-0887](0887-compare-trees-in-the-resident-check.md) (in a knowledge store view, the commits a turn end checked are checked again)
Amended by: [ADR-1117](answers/1117-read-the-views-settled-answers-from-its-checkouts-history.md) (the value `own_answers_unreadable` of `answers`), [ADR-1137](answers/1137-let-an-agent-answer-what-the-background-asks.md) (`suspects` and `confirm` with `--background`)
Related: [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)

## Context

The resident check and the freshness stage run in the knowledge store view and keep their suspicions there. The commit gate, the turn end, and `lervo knowledge freshness confirm` keep theirs in the checkout. Nothing read both. The background therefore asked about documents an agent had already confirmed.

A read-only count on 2026-12-28 in this repository found 439 confirmed and 139 updated entries in the checkout's store and none in the view's, which held 2,601 queued ones. At least 32 of 91 findings had been answered, with nothing changed since.

Reading the two stores as one is not enough. The newest entry that decides a document wins, so a confirmation about one target would hide a question about another. On the same data that rule hid 13 of 100 findings, and 9 of them for a confirmation about another target.

## Decision

1. **A confirmation records what it saw.** Beside the document's hash, `confirm` records each path behind the suspicion's reasons with one digest of the files at or below it (`confirmedPaths`). The digest covers paths and Git blobs of the working tree, so it equals that of the commit that later holds the same content, on any branch.
2. **Content decides, not time.** A confirmation answers a queued reason when the document has the confirmed bytes at HEAD and every path the reason names has the confirmed digest there. A question recorded after the confirmation is answered too. A path below a confirmed directory is covered by it.
3. **Each reason is answered alone.** An answered reason carries `answeredAt` and is no longer asked. The entry's other reasons stay open. An entry with no actionable reason left becomes `confirmed`.
4. **The answer is kept with the question.** The cycle writes the mark into the store that asks, because the confirmation leaves its own store after a few days.
5. **A checked commit is not an answer.** The resident in a view still checks the commits a turn end of the checkout checked. Only a confirmation, or an update of the document, answers for them.

`packages/repository-knowledge/src/document-freshness-answers.ts` owns what a confirmation answers, `packages/repository-knowledge/src/document-freshness-path-state.ts` the digests, and `packages/repository-knowledge/src/document-freshness-unanswered.ts` the reading and keeping. `packages/repository-knowledge/src/document-freshness-queued-findings.ts` hands both stores to it, and `packages/repository-knowledge/src/document-freshness-observation.ts` decides whether the observation is complete. `apps/cli/src/knowledge-freshness-suspicion-command.ts` prints what `confirm` recorded.

## States, privacy, and failure meaning

The queue's health has a new field `answers`, which `lervo knowledge freshness status` shows, a failure with its code, its meaning, and what follows:

| Value                    | Meaning                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `read`                   | The queue left out what the confirmations answer.                                            |
| `agent_store_unreadable` | The checkout's store could not be read. Its answers are missing.                             |
| `undecided`              | Git could not say what the paths hold. Every question stays.                                 |
| `not_kept`               | The answers hold for this cycle but could not be written. The next cycle decides them again. |

`agent_store_unreadable` and `undecided` make the observation incomplete, so a finding missing from it is not taken as resolved. A state an older version wrote has no `answers`, and the status then says nothing about it. `confirmedPaths` and `answeredAt` are additive and hold paths, digests, and times, never file text. When Git cannot give the digests, the confirmation is recorded with `confirmedPaths: null` and answers no later question. `confirm` then prints `confirmed_paths_unreadable` with what it means, and its JSON result has `confirmedPaths: "unreadable"` instead of `"recorded"`.

## Alternatives rejected

- **Put both in one store.** The view's own questions and the agents' answers would compete under the rule that the newest entry wins, which hides open questions as counted above.
- **Compare the confirmation's time with commit times.** A confirmation comes before its commit, and a merge or rebase moves commit times.
- **Mark the whole document confirmed.** It would answer questions nobody looked at.
- **Leave out the commits a turn end of the checkout checked.** The first version did. A turn end answers for the working tree it saw, not for HEAD, and review found four cases in which nobody was asked again: a target changed after its confirmation in the same turn, a document edit that never landed, a turn that merged two confirmed branches into content nobody had seen, and a merged turn's open question about a document that main had edited elsewhere.

## Consequences

- In a replay on copies of the stores of 2026-12-28, the findings of this repository went from 100 to 78 and those of the axli repository from 11 to 10, and no new one appeared. The recorded confirmations have no digests, so the replay rebuilt them from Git history: a path counted as unchanged when its last commit was no later than 10 minutes after the confirmation. The counts show what such confirmations would answer, not what an installed release did.
- With the stores as recorded, without digests, the counts stayed at 100 and 11.
- Deciding the answers took 75 to 127 ms for this repository and 21 to 57 ms for axli, 6 runs each. Whole observations, 6 without and 6 with the checkout's store in turn on a busy host, had a median of 20.3 and 19.9 seconds here, and 7.1 and 6.9 seconds for axli. That shows no slowdown and proves no gain.

## Limits

- A confirmation an older version recorded answers nothing. Findings open at the upgrade leave the queue only by a new confirmation, an update, or the stage's own judgment.
- A reason that names no path, such as a removed command, is always asked.
- A parallel branch that changes any file of a confirmed directory makes the question open again.
- A repository without a view has one store, so its resident still leaves out the commits its own turn ends checked, as ADR-0887 decided. The four cases above stay possible there.
- `suspects` and `confirm` read the resident's questions only with `--background` ([ADR-1137](answers/1137-let-an-agent-answer-what-the-background-asks.md)).
- Fewer findings do not show that the remaining documents are right. Whether Lervo finds the stale ones is a separate question.

## Verification

- `packages/repository-knowledge/test/document-freshness-answers.test.ts`: a checkout and its view, answers before and after a commit, changed targets and directories, several targets, removed and renamed targets, dropped confirmations, the four cases above with the real gate, `confirm`, turn end, and resident, and each value of `answers`.
- `apps/cli/test/knowledge-freshness-gate.test.ts`: what `confirm` prints and returns.
- `packages/repository-knowledge-runtime/test/freshness-view-base.test.ts`: the stage names the checkout.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line, and its absence for an older state.
- Not measured yet: the share of answered findings under an installed release.
