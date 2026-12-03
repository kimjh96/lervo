# ADR-0682: Keep a conversation's workstream across its branches

Status: `accepted`
Decision date: 2026-11-30
Amends: [ADR-0526](0526-bind-workstreams-to-branches.md) (selection in conversation worktrees)

## Context

ADR-0526 binds each workstream to a branch. A conversation's agents often open one pull request per branch, so they move the conversation worktree to a new branch for each one. The new branch had no binding. Selection then cleared the projection, and the next `lervo workstream update` failed with `missing_current_workstream` and the message "No current workstream exists." On 2026-11-30, Mira, Sena, and Juno all hit this ([#758](https://github.com/kimjh96/lervo/issues/758)).

A conversation is one goal, whatever branches it uses. The branch was the wrong key for its worktree.

## Decision

### A conversation worktree selects by conversation

A checkout is a conversation worktree when its newest workspace record, found by the checkout's path digests in the registered repository, is a `conversation` record. Each prompt already makes this lookup. The record's `conversationId` is the key. The registered checkout, worker checkouts, and unrecorded checkouts keep ADR-0526's branch selection.

`.lervo/state/workstreams/conversation-bindings.json`, in the registered repository, maps conversations to workstreams:

| Field           | Meaning                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`.                                                                                                     |
| `bindings`      | At most 256 `{ conversationId, workstreamId }` entries, least recently used first, one per conversation. |

The file is mode `0600`, Git-ignored, local only, and never canonical. It holds only conversation and workstream IDs, with no paths, titles, or content.

### Bound and eviction

The bound evicts the least recently used conversation, not the first one recorded. Binding a conversation moves its entry to the end. Selecting a conversation also moves its entry to the end, but only when the entry sits in the older half, the first 128 places. A selection in the newer half writes nothing. Each prompt selects the workstream, so without this rule every prompt in every conversation would rewrite the file. Rewriting it that often would also make concurrent writers in different worktrees lose each other's updates more often.

Past 256, the entries at the front are dropped. A conversation is therefore dropped only after at least 128 other conversations were bound or selected from the older half since its own last selection. A dropped conversation binds again from its checked-out branch on its next selection. Its branch still holds the mirrored binding, so the conversation loses nothing unless it also moved to a new branch in between.

### Retirement

`lervo workspace retire` and the upgrade's sweep of conversations whose worktree is gone remove the retired conversations' bindings. A retired conversation never resumes: `lervo workspace restore` opens a new workspace with its own conversation and workstream. Left in place, a retired conversation's binding would only take a place a live conversation needs, and at 256 it would push out a live one. Removal is best effort after retirement succeeds, and the bound evicts a binding that a failed removal leaves behind. The branch bindings the conversation mirrored stay, as every branch binding does under ADR-0526.

### Branch bindings stay within their bound

Mirroring adds a `bindings.json` entry for each branch a conversation uses, and that file rejects more than 256 entries. In this repository on 2026-11-30 it already held 89, and 23 of them named branches that no longer existed. When a write would pass the bound, it first drops the bindings of branches that Git no longer has, never the default branch's. Since [ADR-0703](../../../../coordination/work-records/0703-let-nothing-of-lervos-keep-a-finished-worktree.md), it also drops those of branches the default branch or its upstream already holds that no worktree has checked out. If the file is still full, a conversation's mirror is skipped, because the conversation binding still selects. A plain checkout's start or successor still fails closed with `knowledge_reconciliation_conflict`. When every bound branch is still in use, the message says to delete local branches no longer needed. When Git could not list the branches, because it failed or its listing passed the output limit, the message says to retry instead, because no branch is known to be safe to delete.

### One writer at a time

Each prompt in each checkout may select, and several checkouts share both files, so two writes could overlap and one could lose the other's binding. Every read, change, and write of `bindings.json` and `conversation-bindings.json` holds one lock: `withWorkstreamBindingsLock` in `@lervo/repository-knowledge`, a SQLite lock on `.lervo/state/workstreams/bindings.json.lock`. The mechanism is `withSqliteFileLock` in `@lervo/sqlite-connection`, which the CLI's other private files also use. Hub replication advances the default branch's binding under the same lock, so a replicated revision and a checkout's selection never lose each other's write.

A selection that needs no write takes no lock. A selection that writes asks Git first, outside the lock, for the default branch, whether the checkout is a linked worktree, and the branch list when the file is full. Then it decides again under the lock from the files as they are at that moment, reusing those answers, so the lock covers only reading and writing small files. If the lock stays busy for its two-second wait, the selection answers without writing, and a later selection writes. The bind after a workspace start and the removal at retirement also take the lock, and a busy lock never fails either of them.

`lervo workstream start` records its workstream before it binds the branch, so a busy lock there cannot be undone by starting again: that would start a second workstream. Start therefore waits up to ten seconds, five ordinary waits. If the lock is still busy, start fails with `workstream_binding_busy`, names the started workstream, and says to run `lervo workstream current` instead. `lervo workspace start` continues without the binding. Both recover through one selection rule: a projection in this checkout whose workstream no branch and no conversation is bound to is one this checkout started without its binding, and the checked-out branch continues it. A projection that another branch or conversation is bound to still clears, as before.

Hub replication waits up to thirty seconds. If the lock is still busy, the import fails after its event is recorded, and the default branch's binding stays on the predecessor until a later import. Follow-up `pli_161a69e2` makes a later import advance it. An older CLI takes no lock, so in the rollback window its writes to `bindings.json` can still overlap a newer CLI's.

The conversation bindings use their own file. `bindings.json` validates every key as a Git branch name, which rejects `:` and other characters a conversation key could hold. An older CLI in the rollback window would then refuse the whole file with `knowledge_reconciliation_conflict`. No older CLI reads the new file.

### Selection order in a conversation worktree

1. **Conversation bound.** Select its workstream, and bind the checked-out branch to it in `bindings.json`. An older CLI or any branch-only reader then selects the same workstream.
2. **Conversation unbound, branch bound.** Select the branch's workstream and bind the conversation to it. This is how an existing conversation moves over on its first call after the upgrade.
3. **Both unbound.** Nothing is selected, as before, unless the checkout's own projection is bound to nothing at all (see "One writer at a time").

ADR-0526's successor rule applies to both bindings. A projected successor whose origin names the selected workstream rebinds the conversation and the branch. `lervo workstream start` binds the conversation along with the branch. `lervo workspace start` binds the new conversation as soon as its coordination stage writes the workspace record, which happens after the workstream starts. A conversation that switches branches before its first prompt therefore keeps its workstream. A start whose coordination is not active writes no workspace record, so the checkout is not a conversation worktree and has nothing to bind.

The default branch carries the repository-wide workstream that Hub replication publishes. A conversation that checks it out continues its own bound workstream there, but never adopts the repository-wide one or moves the default branch's binding.

### Refusal message

When the projection is absent, `lervo workstream update` now says why and what to run next:

- In a plain checkout: branch `<branch>` has no workstream yet, because each branch keeps its own; start one with `lervo workstream start`, or switch to the branch whose workstream the work continues.
- In a conversation worktree: the conversation has no workstream on this branch or any other; start one with `lervo workstream start`, and it then continues on every branch the worktree checks out.

The message names the branch only, never a path. The code stays `missing_current_workstream`.

No event type, event field, or Hub schema changes.

## Failure meaning

- An unreadable, unsafe, or invalid conversation bindings file, or workspace records that cannot be read, leaves selection to the branch. Lervo neither guesses from the file nor overwrites it. A failed write of the file is ignored for the same reason, and the conversation binds again on a later call.
- An unsafe or invalid `bindings.json` still fails closed as ADR-0526 states.
- A failed removal at retirement does not fail the retirement.

## Consequences

An agent can move its conversation worktree to a new branch per pull request and keep updating one workstream. Branches in plain checkouts stay separate. Every branch a conversation used points at the conversation's workstream in `bindings.json`, so returning to such a branch in another checkout continues that conversation's workstream.

## Verification

- CLI tests start a conversation worktree, switch it to two new branches, update the workstream between them, and keep the same workstream and revision. The new branch is bound to it in `bindings.json`.
- A `bindings.json` written in the old format binds the conversation on first use and never gains a non-branch key. A second conversation keeps its own workstream. A plain checkout's new branch selects nothing, and its refused update names the branch and `lervo workstream start` without a path.
- Unit tests round-trip the file with mode `0600` and fail closed on invalid, duplicated, or linked files. Another unit test fills 256 entries, selects the oldest so it moves to the end, and binds a new conversation, which drops the second-oldest. A selection in the newer half writes nothing.
- Further tests fall back to the branch on an unreadable file, apply the successor rule to a conversation, and leave the default branch's binding in place. A full `bindings.json` drops bindings of branches that are gone. When every bound branch still exists, the mirror is skipped while the conversation stays bound.
- Retirement and sweep tests bind two conversations, retire or sweep one, and keep only the other's binding.
- A conversation started by `lervo workspace start` is bound before anything selects, switches branch, and keeps its workstream and its update.
- Sixteen conversations bind at once while two retire and one more binds, and every surviving binding is in the file. The same test loses bindings when the lock is removed.
- While a test holds the lock, a selection that needs a write still answers without writing. A start fails with the recovery message and its workstream ID. After the lock is released, `lervo workstream current` binds the branch to that workstream, and the other branches keep theirs.
- Lock unit tests run three holders one at a time in an owner-only lock file, and a waiter that outlasts its wait gets `workstream_bindings_busy`.
- A full file whose branches Git cannot list gets the retry message, without telling the owner to delete branches.
