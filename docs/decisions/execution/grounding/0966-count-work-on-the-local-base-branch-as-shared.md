# ADR-0966: Count work on the local base branch as shared

Status: `accepted`  
Date: 2026-12-25  
Amends: [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (which commits dated after the turn began are the turn's)  
Related: [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (reads the same changed paths), pli_c670f2c313db8397410c4351

## Context

[ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) counts only the paths a turn itself changed. A commit dated after the turn began was the turn's when the checkout's reflog created it, or when no remote held it, as with a subagent's branch the turn merged.

A team can land its work on a local `main` without pushing. No remote holds that work, so a turn that rebased onto it took every commit teammates had landed since it began. One such turn in another repository was recorded with 307 changed code paths, and only 24 of them were in its own commit.

## Decision

A commit dated after the turn began is the turn's when the checkout's reflog created it, or when nothing shared holds it. Shared means that a remote holds it, or that the local base branch held it before this checkout took it.

The base branch's own reflog tells that order. Each step of the base during the turn brought in the commits it reaches that earlier steps did not. Of those, the commits under one the turn had already taken are the turn landing its own work, a subagent's branch it merged included. The rest came from someone else and are shared.

A turn takes a commit by creating it or by moving its branch to it, as a fast-forward does. A commit it created proves the order by being on the base at all. A commit it only moved to is told by the time of both steps. A `git checkout` and the start of a rebase only visit a commit.

On the base branch itself, every commit made or merged is on that branch at once. There only a remote tells shared work from the turn's own. The same holds when Git keeps no reflog of the base, because when the base got a commit is then unknown.

The base branch is the one Lervo already finds for a checkout (`baseBranchElsewhere` in `packages/repository-knowledge-runtime/src/checkout-base-branch.ts`). `apps/cli/src/terminal-turn-shared-commits.ts` owns the rule. It runs only when the checkout holds a commit made elsewhere during the turn, within the time limit the turn end already has. No event, state, or stored field changes.

## Consequences

- Work a teammate landed on the local base branch before a turn took it is not the turn's. Work the turn took first stays the turn's after it lands its own branch.
- Work a subagent landed on the base itself, before the turn took it, is not the turn's.
- The same holds for a subagent's work that reaches the base first as a new commit, such as a squash.
- A remote still tells no order: a subagent's work the turn merged and then pushed is not the turn's. That has been so since pli_a833ba95.
- The reflog keeps whole seconds. When a teammate lands work and the turn fast-forwards to it within the same second, the work counts as the turn's.
- A turn judged later is read with the branch the checkout is on then, and with the steps the base took until the turn ended.
- Replaying the turn above gave 24 changed paths of 24 in its commit. The earlier rule gave 313 in the same replay. In 11 runs on a busy Mac the median was 261 ms, against 180 ms for asking only what the base holds now.
- Whether the installed named share leaves such paths out is not measured yet. It is counted from turns recorded after a release carries this rule.

## Rejected alternatives

- **Count everything the base branch holds now as shared.** A turn that merged its subagent's branch and then landed its own would lose that work, because its own landing put it there.
- **Count only commits in the checkout's reflog.** A turn that merges its subagent's unpublished branch would lose that work.
- **Count every local branch as shared.** A subagent's branch is a local branch too, so its work would be lost the same way.

## Verification

`apps/cli/test/terminal-turn-authored-files.test.ts` covers, for a turn on another branch or a detached `HEAD`:

- work a teammate landed that the turn rebased onto, merged, or fast-forwarded to, before and after it lands its own branch;
- a subagent's work taken by a merge, a rebase, or a fast-forward and then landed;
- work the turn only checked out before a teammate landed it;
- a conflict the turn resolved in a landed file;
- a base branch with no local copy, and one with no reflog.
