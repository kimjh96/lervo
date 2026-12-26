# ADR-0966: Count work on the local base branch as shared

Status: `accepted`  
Date: 2026-12-25  
Amends: [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (which commits dated after the turn began are the turn's), [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (section 4: a merge of work that nothing shared holds counts as the turn's)  
Related: pli_c670f2c313db8397410c4351

## Context

[ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) counts only the paths a turn itself changed. A commit dated after the turn began was the turn's when the checkout's reflog created it, or when no remote held it, as with a subagent's branch the turn merged.

A team can land its work on a local `main` without pushing. No remote holds that work, so a turn that rebased onto it took every commit teammates had landed since it began. One such turn in another repository was recorded with 307 changed code paths, and only 24 of them were in its own commit.

## Decision

A commit dated after the turn began is the turn's when the checkout's reflog created it, or when nothing shared holds it. Shared means that a remote holds it, or that the local base branch held it before this checkout took it.

The base branch's own reflog tells that order. Each step of the base during the turn brought in the commits it reaches that earlier steps did not. Of those, every commit the turn had already reached through one it had taken is the turn's own work landing, a subagent's branch it merged included. It does not matter who lands that work, or whether it lands with the turn's own branch, through a merge commit, or by itself. The rest came from someone else and are shared.

A turn takes a commit by creating it or by moving its branch to it, as a fast-forward does. The time of both steps tells the order. A `git checkout` and the start of a rebase only visit a commit.

The files of the turn's commits stay its own, those of a subagent's commits it took included. A landing can add a merge commit that is not the turn's and whose files already hold that work, so matching the files of such a commit does not take them from the turn.

On the base branch itself, every commit made or merged is on that branch at once. There only a remote tells shared work from the turn's own. The same holds when Git keeps no reflog of the base, because when the base got a commit is then unknown.

The base branch is the one Lervo already finds for a checkout (`baseBranchElsewhere` in `packages/repository-knowledge-runtime/src/checkout-base-branch.ts`). `apps/cli/src/terminal-turn-shared-commits.ts` owns the rule. It runs only when the checkout holds a commit made elsewhere during the turn, within the time limit the turn end already has. No event, state, or stored field changes.

## Consequences

- Work a teammate landed on the local base branch before a turn took it is not the turn's. Work the turn took first stays the turn's after it lands, by whichever branch.
- A teammate's unlanded branch that the turn merged looks the same as a subagent's, so it counts as the turn's, before and after it lands. Binding too much asks the turn to declare a file it did not write. Binding too little would leave its own work unchecked.
- Work the turn took and then dropped, as with `git reset`, still counts as taken. When that branch lands later and the turn's branch follows the base, its files count as the turn's. A reflog shows that the branch moved back, not whether the turn gave the work up or is about to put it back.
- Work a subagent landed on the base itself, before the turn took it, is not the turn's.
- The same holds for a subagent's work that reaches the base first as a new commit, such as a squash.
- A remote still tells no order: a subagent's work the turn merged and then pushed is not the turn's. That has been so since pli_a833ba95.
- The reflog keeps whole seconds. When a teammate lands work and the turn fast-forwards to it within the same second, the work counts as the turn's. When the turn merges a subagent's branch and that branch itself lands within the same second, the work does not.
- A turn judged later is read with the branch the checkout is on then, and with the steps the base took until the turn ended.
- Replaying the turn above gave 24 changed paths of 24 in its commit. The earlier rule gave 313 in the same replay. In 5 runs at a system load of about 8.6 the median was 193 ms, and the longest 353 ms.
- Whether the installed named share leaves such paths out is not measured yet. It is counted from turns recorded after a release carries this rule.

## Rejected alternatives

- **Count everything the base branch holds now as shared.** A turn that merged its subagent's branch and then landed its own would lose that work, because its own landing put it there.
- **Count only commits in the checkout's reflog.** A turn that merges its subagent's unpublished branch would lose that work.
- **Count every local branch as shared.** A subagent's branch is a local branch too, so its work would be lost the same way.

## Verification

`apps/cli/test/terminal-turn-authored-files.test.ts` covers, for a turn on another branch or a detached `HEAD`:

- work a teammate landed that the turn rebased onto, merged, or fast-forwarded to, before and after it lands its own branch;
- a subagent's work taken by a merge, a rebase, or a fast-forward and then landed with the turn's branch;
- the same work landed through a merge commit the turn's branch then follows, with a teammate's commit on top that stays out;
- the same work landed by its own branch, which the turn then merges or rebases onto;
- a turn read after its end, once work it held has landed;
- work the turn only checked out before a teammate landed it;
- a conflict the turn resolved in a landed file;
- a base branch with no local copy, and one with no reflog.
