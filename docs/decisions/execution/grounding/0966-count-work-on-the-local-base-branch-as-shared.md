# ADR-0966: Count work on the local base branch as shared

Status: `accepted`  
Date: 2026-12-25  
Amends: [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (which commits dated after the turn began are the turn's)  
Related: [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (reads the same changed paths), pli_c670f2c313db8397410c4351

## Context

[ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) counts only the paths a turn itself changed. A commit dated after the turn began was the turn's when the checkout's reflog created it, or when no remote held it, as with a subagent's branch the turn merged.

A team can land its work on a local `main` without pushing. No remote holds that work, so a turn that rebased onto it took every commit teammates had landed since it began. One such turn in another repository was recorded with 307 changed code paths, and only 24 of them were in its own commit.

## Decision

A commit dated after the turn began is the turn's when the checkout's reflog created it, or when nothing shared holds it. Shared means that a remote holds it, or that the local base branch does while the checkout is on another branch.

On the base branch itself, every commit made or merged is on that branch at once. There only a remote tells shared work from the turn's own.

The base branch is the one Lervo already finds for a checkout (`baseBranchElsewhere` in `packages/repository-knowledge-runtime/src/checkout-base-branch.ts`). `apps/cli/src/terminal-turn-authored-files.ts` asks for it within the time limit the rule already has. No event, state, or stored field changes.

## Consequences

- Work made elsewhere during the turn, landed on the local base branch, and then taken into a checkout on another branch is not the turn's, even when the turn's own subagent made it. A remote has counted the same way since pli_a833ba95.
- A turn judged later is read with the branch the checkout is on then, and with what the base branch holds then.
- Replaying the turn above gave 24 changed paths of 24 in its commit. The earlier rule gave 313 in the same replay. One run took 158 ms with the new rule and 149 ms with the earlier one, which is too few runs to state a cost.
- Whether the installed named share leaves such paths out is not measured yet. It is counted from turns recorded after a release carries this rule.

## Rejected alternatives

- **Count only commits in the checkout's reflog.** A turn that merges its subagent's unpublished branch would lose that work.
- **Count every local branch as shared.** A subagent's branch is a local branch too, so its work would be lost the same way.

## Verification

- `apps/cli/test/terminal-turn-authored-files.test.ts` covers work landed on the local base branch that a turn on another branch rebased onto or merged, a subagent's branch not yet on the base, and a base branch with no local copy.
