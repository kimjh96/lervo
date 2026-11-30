# ADR-0679: Hold only uncommitted changes, and narrow the lease at a turn's end

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0640](0640-coordinate-agents-in-the-workstream-and-let-git-store-and-publish.md) (conflicts surface at claim time), [Lervo ADE coordination](../../../specifications/execution/product-surfaces/ade-coordination.md) ("Conflicts", "How the lease narrows", "Reconciliation", "The message")
Related: [ADR-0205](0205-conflict-safe-repository-agent-workforce.md), [ADR-0222](0222-isolated-agent-workspace-lifecycle.md)
Amended by: [ADR-0689](conversation-claims/0689-look-at-the-holders-worktree-and-check-an-unchecked-turn-again.md) (a claim looks at the holder's worktree before an uncommitted change holds, and a refusal names what it saw)
Supersedes the work item `pli_2773943e`, which this decision absorbs.

## Context

On 2026-11-29 in axli, Haru's conversation kept `citations.toml`, and earlier `ir/__init__.py`, after its change was committed and merged into main. Kian's and Iris's claims of the file were refused for more than 30 minutes, and each refusal named a later time. Haru unblocked them by putting their entries into its own commit.

Two rules held the path:

- **The lease only grew.** A claim added paths and never removed one, and each claim, turn end, and renewal moved the expiry 10 minutes on. A working conversation therefore held every path it ever claimed until it ended, whatever it had committed or merged.
- **Changed bytes held whether committed or not.** A conversation's changed paths, measured from where its branch last met its integration target, held every other claim through `path_changed_unsealed` until the change sealed. A commit on the conversation's branch held its paths as long as an edit still in the worktree did.

ADR-0640 chose claims so that "a conflict surfaces at claim time instead of at merge time". Each conversation works in its own worktree on its own branch, so a commit in one cannot overwrite another conversation's bytes. Where two branches both commit a change to one file, Git finds the overlap when the second one merges. A claim adds something Git cannot give only while a change is uncommitted: two sessions editing the same file at once, each unaware of the other.

Yuna, the product owner, set the scope on 2026-11-29: bytes already in main block no conversation, and a path whose change is committed, with nothing uncommitted left, is open to other teammates until its own conversation writes it again.

## Decision

1. **Only uncommitted changes hold.** A generation's held set is its uncommitted paths: those whose worktree bytes differ from `HEAD`, staged or not, and untracked files Git does not ignore. Another conversation's claim of such a path is refused with `path_changed_unsealed`, whose meaning narrows to "changed and not committed". A path whose change is committed and has nothing uncommitted holds no claim, whether or not it has merged.
2. **The lease narrows at each turn's end.** Reconciliation, at `Stop` and at the lead session's exit, keeps in the lease each entry that overlaps an uncommitted path and releases every other entry, whole. A path the turn claimed and never wrote, or wrote and committed, is released. The lease generation and expiry stay; the revision advances.
3. **Writing a released path claims it again.** The conversation's next write of a released path goes through the claim hook as any first write does. When another conversation holds the path at that moment, through a live lease or an uncommitted change, the claim is refused as before. When the other conversation only committed a change to it, the claim is allowed, and both branches carry a commit to the file.
4. **Git decides committed overlaps.** Two branches with commits to one file merge as Git merges them: changes in separate hunks both land, and overlapping hunks stop the merge as a conflict that a person or the agent resolves. Lervo does not resolve, pick a side, or retry a conflicted merge. Integration into a batch records `integration_conflict` and keeps the source sealed, as it already does.
5. **Reconciliation judges and claims only uncommitted paths.** It still records every changed path, committed or not, because sealing, the bound, and the ADE read the whole change. It claims the conflict-free uncommitted paths and reports a conflict only for an uncommitted one. A committed path is never judged, so a conversation that committed a file another conversation took afterwards is not blocked for the other's later work. Committing a path that was `unresolved` resolves it at the next reconciliation, since the commit no longer holds anything.
6. **Sealed changes keep holding until they integrate.** `path_awaiting_integration` is unchanged. Sealing requires a clean checkout, so a sealed generation has no uncommitted paths and holds only through its sealed result, which keeps integration in small steps from interleaving.
7. **Refusals name no time.** A live lease renews while its holder works, so its expiry is not when the path frees. A refusal by a conversation's lease says to try again after the holder's current turn ends. A refusal by an uncommitted change says the change was not committed as of the holder's last turn end. It says to try again after the holder commits the change and the holder's current turn ends, such as "try again after Arin commits that change and Arin's current turn ends". The holder's turn end is what rewrites the changes file, so a commit made mid-turn still holds until then.

## State, events, privacy, and failure meaning

- **State.** The generation's changes file, `conversation-changes/<record ID>.json`, keeps `paths`, every changed path's bounded cover, and gains `uncommittedPaths`, the uncommitted paths' bounded cover, and `uncommittedOverflow`. Both are owner-only and never published.
  - A record without `uncommittedPaths`, written by an earlier release, holds its whole `paths` until the next reconciliation rewrites it. Earlier readers ignore the new fields, so they keep holding the whole set.
  - When both sets together would pass the state bound, the record keeps only `paths`, which then holds whole, as before this decision.
  - An uncommitted set past the bound holds its top-level entries, as the changed set does, and the reconciliation claims and narrows nothing.
- **Events.** One new type, `assignment.lease.narrowed`, at event schema 18: `assignmentId`, `agentId`, `leaseGeneration`, `revision`, `expectedPathDigest`, `expectedPathCount`, `removedPathCount`, `cause: reconcile`, and `occurredAt`. It carries no path: the released entries appear only as a count, and the kept ones as the digest and count of the set. Schema 17's readers already shipped, so the type cannot join 17.
- **Privacy.** No path, file content, or commit message leaves the host. The changes file stays beside the workforce state, mode 0600.
- **Failure meaning.**
  - Below schema 18 the narrowing commits without its event. This is an exception to ADR-0205's rule that a transition commits only with its event: the automatic writer target is still 16, and a lease that keeps paths it no longer changes refuses other conversations for as long as its session works. The next `assignment.lease.widened` carries the narrowed set's digest and count.
  - At schema 18 or later a failed event restores the assignment's bytes, the lease keeps its entries, and the reconciliation goes on to claim and renew.
  - When the assignment's revision under the lock differs from the one read before Git listed the changes, a claim landed meanwhile and nothing narrows that time.
  - A Git listing that fails or runs out of time defers the reconciliation, as before; nothing narrows and nothing is released.

## Review criterion

Orin reviews the change against one question: when two conversations hold separate commits to one file, does Git surface the overlap, and does neither side's work get overwritten without anyone seeing it? The change ships with tests that show:

- A path committed in conversation A is released at A's next `Stop`, and conversation B can then claim and write it.
- When B has an uncommitted change to the path, A's next write of it is refused with `path_changed_unsealed`.
- When A and B both commit overlapping changes to the file, merging the second branch into main stops with a conflict, main keeps the first branch's bytes, and the second branch keeps its own.
- When their changes touch separate hunks, both land in main.

## Consequences

- A conflict surfaces at claim time only for work in progress. Parallel commits to one file surface when their branches merge, as Git reports them, which ADR-0640 meant to avoid. The cost is a merge conflict that someone resolves; the gain is that a committed change never blocks the team.
- A conversation that commits often releases its paths often. One that keeps its edits uncommitted holds them until it commits, so committing finished work is what frees it for the team.
- Lervo's own agents, such as knowledge convergence writers, may write a document a conversation committed but did not merge. Their pull request then meets the conversation's in the same way.
- A write that skipped the claim hook, such as an undetected shell write, and was committed in the same turn is never judged. Its overlap surfaces at merge.
- A write to a path the lease already held, made by another session of the lead between the listing and the lock, can be released while it lands. The next reconciliation finds it uncommitted and claims it again, or reports it when another holder took it meanwhile.
- Whether a sealed change should stop holding its paths as well is left open. Sealing and integration in small steps are not in daily use yet.
