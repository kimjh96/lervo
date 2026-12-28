# ADR-0552: Check changes against the canon that names them

Status: `accepted`
Decision date: 2026-11-01
Amends: [ADR-0459](../orchestration/improvement/0459-measure-context-hits-and-usage-on-every-channel.md) (miss rate)
Amended by: [ADR-0562](../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (governing is only selected canon that names an edited path), [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (changed code no canon names is found and shown), [ADR-1023](1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md) (any current document governs the paths it names, in whatever folder it stands)
Related: [ADR-0541](0541-bind-agent-queries-to-the-turn-and-observe-path-references.md) (turn selection), [ADR-0551](../../knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md) (link web)

## Context

The Do felt outcome says a result that conflicts with canon is flagged with the conflicting source. [ADR-0459](../orchestration/improvement/0459-measure-context-hits-and-usage-on-every-channel.md) defines the miss rate: turns whose change touched an unselected canonical document. Neither existed.

At Stop, Lervo already knows the turn's changed paths and the documents the turn selected or loaded. It did not know which canonical documents govern a changed path. Compact turns rarely select anything (ADR-0550), so an agent could change a file that a decision names without reading that decision.

## Decision

### The governing index

A canonical document governs the code and configuration paths it names. The index maps each strongly referenced path to current canonical and instruction documents: Markdown links, fenced file names, and inline code paths with an extension or a trailing slash. Weak references, Markdown targets, historical documents, and roadmaps are left out, and they are filtered before the per-document reference bound so they never displace code paths. Roadmaps name code paths as delivery evidence, not as rules over them. A changed path is governed by documents naming it or any directory above it.

The link-web rebuild ([ADR-0551](../../knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md)) writes the index from the same documents to `.lervo/state/governing-index.json`. On the Mac checkout of `lervo` this adds about 0.05 seconds.

### Stop records misses; the next turn checks them

At Stop, a governing document that the turn neither selected, loaded, nor edited is a miss. The hook records one entry per repository-changing turn, keyed by the turn's prepared context event, and keeps each provider session's newest turn's misses as that session's pending check. A retried Stop for the same turn records nothing new, because its turn selection may already be closed. The same session's next owner turn shows one optional line naming up to three changed paths and five governing documents, asking the agent to verify the change against them. The line yields to owner rules like other optional lines. It is marked shown only after the hook prepares a turn that contains it, and only if the session's pending check is still the one that turn showed; a newer check stays pending.

Pending checks are kept per provider session because linked worktrees and parallel sessions share one state root. With one shared pending check, a prompt showed another session's turn as "the last turn", and another session's Stop that missed nothing cleared a check before its own session saw it (pli_a0dcee25). A Stop now replaces or clears only its own session's check. Each Stop and each shown mark reads, changes, and writes the whole file while holding the private file lock beside it (`turn-governance.json.lock`), so a Stop that overlaps another session's Stop or a prompt's shown mark no longer loses that check or mark (Orin, #1834); a lock that stays held past its wait loses only that observation, as any other failure of the step does. A prompt with no provider session shows none. At most 64 sessions' checks are kept, and the oldest go first; checks older than seven days are dropped with the turns.

Stop is not blocked. A block costs another provider turn on every governed change. A path mention is a weak signal. The check is deterministic and explainable: it names the exact sources and the reason, "the canon that names it". Whether the change conflicts is judged by the agent that reads those sources.

### Health reports the miss rate

The Find value gains `governedTurnCount` and `missedTurnCount` over seven days. The Find gap line shows "N/M changing turns missed governing canon".

## State, events, privacy, and failure meaning

- `.lervo/state/governing-index.json`: `schemaVersion: 1`, `documents`, and `entries` (path → document indexes, at most 16 per path).
- `.lervo/state/governing-index.json` also lists `truncated` documents that reached the reference bound.
- `.lervo/state/governing-index.json` names the documents it was made from by `inputDigest`, the input digest of the link web ([ADR-0551](../../knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md)). It is reused only when that digest equals the one in `link-web.json`. The two files are saved one after the other, so a failed second save would otherwise leave an index of other documents standing. An index without the digest, from an earlier release, is made again at the next look.
- An index over 4 MiB, the bound of its reader, is not kept (pli_563773e2). A note takes its place: `schemaVersion: 1` and `tooLarge` with `bytes` and `maximumBytes`. It reads as no index, so an earlier, smaller one is never taken for the current one. The link summary beside it is still written and carries the size as `governingIndexTooLargeBytes`, and Find is `partial` with `governing_index_too_large`. The size is judged again when the documents change or the bound does. Recovery is a smaller index: fewer documents, or fewer code paths in them; no part of the index is dropped to make it fit. `apps/cli/test/link-web.test.ts` covers it.
- `.lervo/state/turn-governance.json`: `schemaVersion: 3`, `turns` (the newest 500, each `turnKey`, `at`, `changedCount`, `governingCount`, `missedCount`), `hours`, `countedSince`, and `pending`, a list of at most 64 entries, one per provider session (`session`, `turnKey`, `at`, `changed`, `missed`, `shownAt`). The provider session ID is an opaque identifier the hook already receives.
- `hours` holds the older turns, summed per hour (`apps/cli/src/turn-governance-tally.ts`). Until pli_ae97be49 a turn past the newest 500 was dropped: on 2026-12-26 this repository's 500 turns reached back 2.5 days, and health showed their counts as seven-day counts. The newest 192 hours with a turn are kept: the 169 the seven days can touch, and room for hours a wrong clock stamped ahead. So what each Stop reads and writes does not grow with the week's turns. The hour the window begins in counts whole, so the counts reach back at most one hour more than seven days.
- What is kept is bounded by count, never by the newest turn's own time: until pli_8bbe11f4 one turn stamped by a clock eight days ahead dropped the whole week, and the rest was still told as seven days. A turn stamped ahead is not counted until its time comes. When an hour is dropped, `countedSince` moves to its end.
- `countedSince` is the moment after which no turn is missing: when the counts began, or the end of the newest hour dropped. While that is less than seven days ago, health says how far back they reach. A file from before this field does not say whether it dropped a turn, so its oldest turn is taken. A `countedSince` that is itself ahead vouches for nothing yet, so the oldest turn or hour already past is named.
- A version 1 file is read for its `turns`. Its single `pending` check names no session, so it is dropped rather than shown to a session that did not make it.
- Both files are private, mode `0600`, and deletable. They hold repository paths and counts, never content, prompts, or replies. No event is added.
- `apps/cli/src/turn-governance-record.ts` alone reads and writes `turn-governance.json`. One that is there and does not read is moved aside whole and named in `lervo application attention`, never written over (pli_563773e2). One that cannot be opened is said in the next prompt with `turn_governance_unread`, and leaves the counts of health unknown and health still published (`apps/cli/test/repository-health-governance-unread.test.ts`).
- Without an index nothing is recorded, so a missing index never reads as zero misses. A failed write loses one observation and never blocks Stop or a prompt.

## Verification

- `apps/cli/test/turn-governance-tally.test.ts` covers a week of 2,000 turns whose sums equal those of the same turns kept one by one, the window's edge, counts that stay absent, and a file from before the sums.
- `apps/cli/test/turn-governance.test.ts` covers file and directory governance, historical and non-canonical exclusion, the reference bound, recording without an index, misses, consulted documents, retried Stops, exact shown marking, the seven-day summary, per-session checks that another session's Stop neither shows nor clears, overlapping Stops and a shown mark beside an overlapping Stop that both stay, the 64-session bound, and reading a version 1 file.
- `apps/cli/test/repository-health-projection.test.ts` covers the miss-rate wording.
- On the Mac checkout of `lervo`, a simulated turn changing `apps/cli/src/upgrade-apply.ts`, `apps/cli/src/upgrade-stage-policy.ts`, and `packages/documents/src/document-layout.ts` named the decisions that cite those files.
