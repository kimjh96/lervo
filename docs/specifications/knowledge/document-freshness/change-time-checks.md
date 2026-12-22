# Document freshness change-time checks

This contract implements [ADR-0716](../../../decisions/knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md). It checks living documents at the commit and the turn whose change touches what they name. The background stage spends provider budget only on what those checks leave. The [pipeline](pipeline.md#detection-input) describes how the stage reads the queue they fill.

## Document kinds and the summary set

A tracked Markdown document is `record` (under a `documentFreshness.recordRoots` root), `historical` (the ADR-0464 classifier), `tool_generated` (a repository tool owns its bytes), or `living`. Only a living document can become suspect, reach an agent, or reach a provider. A summary is a living document with strong links to living documents in at least `documentFreshness.summaryMinimumAreas` areas, its own area included. It is a derived property, not a kind.

## Commit gate

`lervo knowledge gate --action commit` checks every staged path against the stored relation web of the checkout, or of the main checkout when the linked worktree has none. It runs within 500 ms and never holds a commit. It also stops 1.5 seconds into the gate's process, so it ends inside the hook's two-second watchdog with time left to record a miss. The check runs once the gate has decided, or has failed to decide, and before the gate writes anything to the knowledge store: its own record, the record of a check that failed, and the records earlier gates left in the checkout. Each of those writes waits for the store's one writer. A commit whose decision came after the hook's two seconds has run too, so it gets the same check, which then records its miss. Listing the staged paths, reading the web, and reading the stored sets each check both bounds; past either one, the gate records `deadline_exceeded` and reads nothing more. It prints the documents the commit makes suspect, at most eight, summary documents first, with the rest counted. Each line names the document line, the target, and the reason, then the two commands below. It writes a `commit_gate` suspicion set. Lervo's `pre-commit` hook passes these lines to Git's stderr when the gate prints them before the hook acts on its answer, which is at the gate's end or, once the gate has let the commit run, at 2 seconds. Lines printed later are not shown at the commit; the `commit_gate` set keeps them for `lervo knowledge freshness suspects` and the turn end. The hook drops what a gate it gave up on at 2 seconds had written ([fail open](../knowledge-store/delivery.md#lervo-git-hooks)).

When Lervo's own `pre-commit` hook is not installed, the provider hook runs the same check before a commit command. It checks every change the command may commit, staged or not, and says so. Its check stops 250 ms before the provider hook's 1.5-second bound, so a check past it records itself as unchecked. A gate that cannot finish prints one line, such as `Lervo could not check documents for this commit (staged_paths_unavailable); the turn end, else the resident, checks it.` It records an unchecked change. Its reason codes are `relation_web_missing`, `deadline_exceeded`, `store_unavailable`, and `staged_paths_unavailable` (Git could not list the staged paths).

The commit gate never reports a new header relation (`Supersedes:` and the rest), because the stored web predates the commit. It also never reports a summary-set change. The turn end reports both.

## Agent commands

- `lervo knowledge freshness suspects [--root <path>] [--json]` lists open suspicions: the document, its state (`open` or `unresolved`), and the enforcement point that raised it.
- `lervo knowledge freshness confirm <path> [--root <path>] [--json]` records the agent's statement that the document still holds. The statement is bound to the session, the document hash, and the hash of each line that names a reason's target. A path with no recorded open suspicion is checked against the calling session's open turn, as the declaration checks it; a suspicion the turn raises is recorded already confirmed (see Turn end). Any other path is refused. Nobody verifies a confirmation. Three consecutive confirmations of the same line hash make that edge a pointer edge, which raises only structural reasons from then on.
- `lervo knowledge freshness status` adds the summary set with each document's area count and its margin above the threshold, for example `summary set (4 areas): AGENTS.md 9 areas (+5)`.

## Turn end

At a managed session's `Stop`, Lervo refreshes the web and looks up suspicions for the paths the turn authored since its prepared revision, committed or not. A path counts as the turn's own only when its bytes differ from the prepared snapshot. Changes an earlier turn or another session left uncommitted are not the turn's, and a merge adds none. The turn's commits come from the reflog. A document the turn updated, or one confirmed during the turn, is left out. The open entries that this checkout's commit gate and earlier turn ends left for documents the turn updated are settled as `updated`.

- When suspicions other than `target_amended` remain, the first `Stop` blocks once. A reconciliation block joins the same message, so a turn blocks at most once.
- The second `Stop` lets the turn end. Each open entry of the session's newest turn-end set becomes `updated` when the agent changed the document after the first `Stop`. Otherwise it becomes `unresolved`. The set records each document's hash when it was suspected, which tells the two apart.
- The turn-end set lists every commit the turn created and checked, even when it found nothing. The resident never checks those commits again.
- A turn end that does not finish within its 2.5-second bound records `deadline_exceeded` and no set. It does not block, and the resident checks its commits. The bound starts before Lervo reads the turn's change from Git and covers the web refresh and every later step. Each step checks it and stops: no further Git command, no web build or web write, no set. Work the hook stopped waiting for therefore ends within one step of the bound instead of running on in the background.
- `lervo terminal declare` refuses `canonical_sources_current` while the turn has open suspicions, and names them.
- The declaration's check records nothing, so before `Stop` the store holds none of the turn's suspicions. `confirm` therefore records the turn's suspicion of the document as one entry that is already `confirmed`, and the declaration and the turn end read it as a confirmation made during the turn. The entry has no session digest and no checked commits: the second `Stop` and the next turn's delta do not read it as the session's turn end, and the resident still checks the turn's commits. A turn change that cannot be checked fails `confirm` with its reason code first.

## Resident check

Before the stage reads the queue, the resident checks the commits since its last checked revision that no turn end checked. These are commits by people, by `unmanaged` sessions, by turns that never reached `Stop`, and merged from other machines. Their suspicions enter the queue at once as `queued`. The [pipeline](pipeline.md#detection-input) specifies its range, steps, and unchecked records.

## Notices

No notice asks the owner to act. Lervo never reports a check it could not finish as passed.

| Situation                         | Where the agent or owner sees it                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A gate could not check            | One line at the commit and in the `Stop` reason, with the reason code; the change is recorded as unchecked, and repository health counts unchecked changes.                                                                                                                                                                                                             |
| A turn ended with open suspicions | The session's next turn gets one line per document, at most three, then a count: `Lervo: README.md is still suspect (links docs/architecture/system.md); update it in this work or run lervo knowledge freshness confirm README.md.` The line drops when the document changes, a later set decides it, or the queue takes it after 24 hours.                            |
| The summary set changed           | The turn end names each document the change moves into or out of the set, such as `Lervo: README.md leaves the summary set (3 areas, needs 4).` A blocked turn carries it in the block. Otherwise the set records it, and the session's next turn gets the line while that set is the session's newest and younger than 24 hours.                                       |
| The stage stalled                 | Repository health reports a freshness gap when the last cycle had findings, left its fence open for the next cycle, and no cycle followed for 6 hours: `The stage has not run for 8h (resident checked); see lervo knowledge convergence status.` A closed fence waits for a change, a hold, or a retry by design and writes nothing meanwhile, so its age is no stall. |

## State and events

Suspicion sets live in `.lervo/state/knowledge/freshness-suspicions/sets.json` under one lock. The store keeps at most 512 sets. Settled sets expire after 30 days, and sets dropped for capacity are counted. `unchecked.json` holds at most 256 unchecked changes, and `resident.json` holds the resident's checked revision. Payloads hold paths, hashes, line numbers, reason codes, and counts, never document or diff text. The private state follows the section 7 shapes, with these additive fields: `sessionDigest`, `checkoutDigest`, `checkedCommits`, and `summaryNotice` on a set, `suspectedHash` on a turn-end document, and the confirmation's `sessionDigest` and `lines`.

The section 7 events (`document.freshness.suspicion.recorded`, `.suspicion.settled`, `.summary_set.changed`, and `.gate.unchecked`) join the next event schema once their readers ship (ADR-0332). Until then the private state is the only record. On activation, a record candidate that is not resolved becomes `superseded` with `document_kind_record` in its private candidate record, and no `candidate.rejected` event is appended. That code joins the event's reason enum with the same schema.

## Implementation limits

- The second `Stop` does not bind its open entries to the session's work record, so the next-turn line reaches the same provider session only. A new session for the same work is not told. The queue still takes the entries after 24 hours.
- The resident does not report summary-set changes. It has no web from before the range, and the `summary_set.changed` event that would carry its notice is not in the schema yet.
- A stage that dies after a cycle that closed its fence is not reported as stalled, even while HEAD moves on. The resident check runs inside the stage, so the queue stops filling too, and health shows `within_target` until the cycle value expires after 24 hours. Comparing the last cycle's HEAD with the current HEAD would catch it.
- The stall is reported only as a repository health line. Its stop-ledger entry (ADR-0562 section 3) waits for the section 7 events.
- A document counts as updated when the turn changed it at all, even when it changed before the commit that made it suspect.
