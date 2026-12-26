# ADR-0789: Land a record by the heads its agent pushed

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md) (section 4, landing), [ADR-0700](0700-call-agents-only-when-work-changes.md) (a merged result calls its worker, learned from Git)
Supersedes: [ADR-0748](0748-hold-a-turn-that-merged-while-its-record-has-no-result-commit.md)
Amended by: [ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md) (sections 1, 2, and 3, and the refused-push limit)
Related: [ADR-0788](../../operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (decision 4), [ADR-0687](../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (Lervo's Git hooks), [what a record waits for](../../../specifications/knowledge/work-records/observed-waits.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#lervo-git-hooks), `pli_74f5686d`, `pli_90a4ef55`

## Context

ADR-0737 section 4 closes a result, or calls its agent, when the result's commit lands on the default branch. A record whose agent merged its pull request without giving a result commit never lands. ADR-0748 answered that with a `Stop` hold: a turn whose tool calls ran `gh pr merge` was held once until the agent gave the merge commit.

That hold reads a command line. A merge through GitHub's web interface, `gh api` spelled another way, or an auto-merge armed in an earlier turn is not a `gh pr merge` call, so the record stays open and nobody is asked. ADR-0788 removed the release hooks that read a merge command for the same reason and left this one to a follow-up.

Git, not the merging command, says that work landed. Lervo calls no forge (ADR-0700), so it cannot ask which pull request merged. It can know which commits the agent's checkout pushed, because Lervo's own `pre-push` hook already runs on every push there.

## Decision

### 1. The pre-push hook names each pushed head

- Lervo's `pre-push` hook (v3) keeps Git's input in a temporary file.
- Once the gate and any repository hook let the push run, it appends `<commit> <remote ref> <UTC time>` for each ref the push sends to `lervo/pushed` under the checkout's Git directory (`git rev-parse --git-path lervo/pushed`).
- A deletion, whose commit is all zeros, is skipped.
- A failure to write keeps no head and never refuses the push.
- Both hooks now run the repository's own hook as a child and exit with its status, where v2 replaced itself with it through `exec`. The `pre-push` hook needs the child to write its lines after that hook let the push run.
- Since [ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md), the hook (v4) also names the remote, and a turn's end keeps a line only when Git's record of that remote says the push reached it.

### 2. A turn's end keeps the heads with its record

**Claiming the marker**

- A whole turn end, or the held part of a held end, claims the marker of the session's worktree. A names part of a held end claims nothing.
- It renames the marker to a name of its own before reading, so a line a push appends meanwhile starts a new marker.
- A claim an earlier end left, because its move was refused or it stopped, is read with it.
- Only branch heads (`refs/heads/…`) with the hook's UTC time are read; tags, notes, and malformed lines are not.
- A marker over 64 KiB is not read.
- Heads are read in the order their files were claimed and, within a file, in the order the hook appended them, so an earlier end's claim never reads as newer than a later push, even within one second ([ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md)). This section first decided to order by the second each line names, which read two claims left within one second by file name.

**Writing the heads**

- The heads go with the record the turn was for, or with the record a review turn reviews. That record must be open, worked by the session's agent, not itself a review, and without a result commit.
- Each new head becomes a `plan.work.pushed` event with `landedRevision: null`, written in the same move as the turn's end.
- The claimed files are removed only once that move is written; a refused move leaves them for the next end.
- A record keeps at most 8 heads, the newest last.
- A head pushed again counts at its latest push, so a branch pushed back to an earlier head names that head as the newest.
- A turn whose heads are already the record's newest adds nothing.

### 3. A landing look calls the record once

`landingCommits` adds the kept heads of each record that can still be called: open, not stopped, with no result commit, and with its worker's move. When Git says the default branch holds one of them, `resultsLanded` makes the record `ready` for its worker and writes a `plan.work.pushed` that names the newest such head with `landedRevision` set to the revision of that call.

That event clears the record's heads, and a later push starts over. Clearing alone did not stop the same commit coming back, from a claim read again or a push to another ref, so since [ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md) the record never keeps a commit its landings cleared, and the same landing never calls again.

The call says which push landed and how to name it: "Your push of `<ref>` at `<commit>` is on the default branch now, and this record has no result commit." It asks the agent to:

- give the result with `lervo work done <item-id> --commit <commit> --branch main` when the push carried this work and the done-when is met;
- go on when more remains;
- end when it carried other work.

Only the call whose revision the event names says this.

### 4. The merge-result hold is removed

`merge-result-stop.ts`, `work-record-merged.ts`, their tests, and the `merge_result_deadline` and `merge_result_unreadable` reasons are removed. No `Stop` reads a merge command. The adapter still classifies a merge call for the owner-rule turn judgment.

### New event

`plan.work.pushed`:

- **Required fields.** `itemId`, `commit` (40 to 64 lowercase hex digits), `ref` (`refs/…`), `landedRevision` (a revision, or null for a push), and `occurredAt`.
- **Privacy.** A commit and a ref name only. No message, path, or command text is kept.
- **Failure meaning.** A push that wrote no marker line, or whose turn end was not written, keeps no head, so its landing calls nobody and the record waits as it did before ADR-0748. A landing event that cannot be written calls nobody, and the next look tries again.

The event's schema version stays 22, as it did for `plan.work.shown`. Readers select work events by type, so a release that does not know `plan.work.pushed` never reads it and reads each record as before.

## Rejected alternatives

- **Keep the command hold beside the push.** It guards only one merge path, and the push covers that path too.
- **Read merged pull requests from the forge.** ADR-0700 keeps Lervo off the forge, and a pull request names a record only in free text.
- **Close the record when its head lands.** A push may carry other work, and the done-when may ask for more, such as a release or an install. Only the agent can say, so the landing calls it.
- **Record every push of the checkout under the session's last record.** A turn's end knows the record it was for. A push with no turn end, such as one from a plain terminal, belongs to nobody Lervo can name.

## Consequences

- A record lands the same way whether its pull request merged through `gh pr merge`, the web interface, `gh api`, or an auto-merge.
- A turn that merges costs no extra `Stop` round. The call comes on the next landing look after the merge reaches the default branch.
- A push that carried other work calls the agent once; the agent ends.

## Limits

- **Squash and rebase merges.** The default branch then holds new commits, not the pushed head, so the landing is not seen. Lervo's repository merges with merge commits.
- **No Lervo hook.** A checkout with a hook of the user's at `pre-push`, a foreign `core.hooksPath`, or a push with `--no-verify` writes no marker.
- **No turn end.** A push from a plain terminal, or from a session no turn end reads, is kept by nobody; its marker waits for the next turn end in that worktree.
- **A refused push.** The hook runs before the remote accepts the push, so a head the remote refused was kept. Since [ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md), a turn's end keeps a head only once the remote-tracking ref holds it, so a refused push and a dry run keep nothing.

## Verification

`packages/repository-knowledge/test/work-record-pushed.test.ts`:

- After a web or `gh api` merge, which no turn's command shows, the head on the default branch calls the worker once, names the head, and clears the heads.
- A head is kept once, at its latest push, and a record keeps the newest 8.
- When several kept heads landed, the call names the newest, and a later push keeps what that call names.
- A review turn keeps its pushes with the record it reviews.
- A record with a result commit, another agent's record, a record its agent no longer holds, a stopped record, a closed record its worker still holds, and a review that a review of a review is for keep or call nothing.

`apps/cli/test/work-pushed-marker.test.ts`:

- The marker yields each branch head once, at its latest push, and skips tags, malformed lines, and a time the hook does not write.
- Heads from a claim an earlier end left and from the marker are ordered by push time, and within one second the left claim reads first.
- A line appended after the claim stays for the next claim.
- A checkout outside Git reads null, and an oversized marker reads nothing.
- A whole end keeps the heads with its record and removes the marker.
- A names part claims nothing and its held part keeps the heads.
- A refused end leaves the marker.

`apps/cli/test/work-pushed-call.test.ts`:

- The landing call names the push and the `lervo work done` command with its commit; a later call of the record does not.

`apps/cli/test/knowledge-git-hooks.test.ts`:

- Through a real push to a bare remote, the v3 `pre-push` hook names each branch head the push sends, and a claim not released is read again.
- A push from a linked worktree, as every Lervo workspace is, is claimed by that worktree's end and not by the checkout it was added from.
- A push the repository hook or the gate refuses names nothing, and a tag or a deletion yields no head.
- The repository's own `pre-push` still gets Git's arguments and pushed refs.

Source search:

- `git grep -n -F "gh pr merge" -- apps/cli/src` finds only the pre-tool classification of a merge call that [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) selects owner rules for; no `Stop` hold or release hook matches a merge command.

## Rollout

1. This ADR and its code in one pull request on top of [ADR-0788](../../operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md)'s, reviewed by Orin. It ships as a `minor` CLI change.
2. `lervo upgrade --apply` replaces the v2 hooks with v3 in each checkout. Until then no marker is written and records land as before ADR-0748.
