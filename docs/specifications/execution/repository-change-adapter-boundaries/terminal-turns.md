# Terminal turns

`apps/cli/src/terminal-repository-change.ts` returns null when:

- Lifecycle inspection reports no change in the repository's own checkout.
- The writable event schema version is below 3.
- The prepared context lacks a string observation ID.
- The repository's own checkout holds no prepared snapshot of the turn. A turn that began in a linked worktree has none there, so it records no repository change even when it ended in the repository's own checkout. Its paths are still counted by the governance check, and the resident freshness check reads the commits it left on the default branch.
- The prepared snapshot's revision differs from the lifecycle's before revision.

The change is always that of the repository's own checkout. When a turn began there and ended in a linked worktree, lifecycle inspection compared the worktree, so the adapter captures the repository's own checkout again and compares it with the prepared snapshot; equal revisions record nothing. The linked worktree's branch changes are never recorded ([ADR-0633](../../../decisions/execution/providers/hooks/0633-record-a-linked-worktree-in-its-registered-repository.md)).

The adapter captures a fresh after snapshot. If its revision differs from the lifecycle's after revision, it returns null rather than binding post-inspection changes to the observed turn. A null repository-planner result also produces no append. Otherwise, it stores the manifest and requires the returned content hash to match the planned source-manifest hash.

Planning uses source kind `terminal_turn` and the supplied turn event ID. The project ID is passed when the supplied storage exposes a manifest. Prepared snapshots (`apps/cli/src/terminal-prepared-snapshot.ts`) contain hashes, optional commit coordinates, and the commits of a merge that waits for its commit (`mergeHeads`), not former dirty file bodies; planning establishes neither reconstructability nor successful semantic review.

The planned change covers every path whose bytes differ, including those a branch switch or a merge brought in, because the repository's content did change. `stoppedTurnChanges` (`apps/cli/src/terminal-turn-changes.ts`), which the governance check and the host context outcomes read, keeps only the paths the turn wrote itself ([ADR-0862](../../../decisions/execution/grounding/0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md)). It answers for each checkout the turn worked in: its paths, or `store_unavailable`, `turn_change_unavailable`, `deadline_exceeded`, or `turn_authorship_unknown` when they cannot be told. One checkout that fails takes nothing from the others.

Those checkouts are the one the turn began in, the one it ended in, and any other its calls reached, which `apps/cli/src/terminal-turn-reached-checkouts.ts` notes before each call runs ([ADR-0913](../../../decisions/execution/grounding/0913-note-the-checkouts-a-turn-reaches-as-its-calls-run.md)). So a turn that edits a worktree and comes back is told there too. In a checkout it only reached, a change counts as the turn's when its file tools named every changed path. Any other change is `turn_authorship_unknown`, since another session may have made it, and a checkout left unchanged is not named.

`appendTerminalRepositoryChange` accepts an existing transaction, derives append coordinates through `terminalEventDraft`, and delegates to `appendRepositoryChange`. It neither opens the transaction nor appends the observed turn itself. The caller owns atomic pairing with `terminal.turn.observed`, fail-soft hook handling, and any worker launch.
