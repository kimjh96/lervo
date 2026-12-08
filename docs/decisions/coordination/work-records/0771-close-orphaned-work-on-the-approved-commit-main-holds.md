# ADR-0771: Close orphaned work on the approved commit main holds, and let the delegate hand it on

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0765](0765-let-the-owners-delegate-act-on-what-the-owner-holds.md) (decision 2, what the delegate may do), [work records](../../../specifications/knowledge/work-records.md) (taking a result)
Related: [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md), [ADR-0768](0768-call-the-owners-delegate-on-what-the-owner-holds.md), [approvals](../../../specifications/knowledge/work-records/approvals.md), [commands](../../../specifications/knowledge/work-records/commands.md)

## Context

After [ADR-0768](0768-call-the-owners-delegate-on-what-the-owner-holds.md) shipped (#1467), Lervo called the owner's delegate on 34 records the owner held. The delegate could not close or move two kinds of them (pli_2e58b9df).

**A result with no commit.** pli_86a2d925: a review approved the fix as `5854eaeb9`, and #1159 and #1160 merged it on 2026-12-04. The worker gave its result without naming a commit, and then its conversation was removed. Every way to close the record was refused:

- `lervo work done` was refused with `work_not_approved`. `covers` in `work-record-approval.ts` matches an approval that names a commit only to a result that names the same commit, or a merge that lands it. A result with no commit matches no such approval.
- `lervo work done --commit 5854eaeb9` was refused with `work_take_has_no_verdict`. `acceptResult` refused any commit on a take, so a commit could not be read as a verdict.
- `lervo work return` was refused with `work_worker_gone`, because the worker was gone.

Cause: an approval matches a commit, the result named none, and a take could not add one.

**Work whose worker is gone.** pli_3274dbe5: Eren's conversation that held the work was removed, so the owner held it. The delegate tried to hand it to Eren's live conversation:

- `lervo work assign <item-id> --to` was refused with `work_not_yours`. `handWork` lets the worker or an agent above hand work on, and its `byAbove` check did not count the delegate. A record the owner asked for has no agent above it.
- `lervo work return` was refused with `work_worker_gone`. That refusal is right: no worker is left to send the work back to.

Cause: ADR-0765 let the delegate take, send back, and drop, but not hand on.

## Decision

### 1. A result with no commit is taken on the commit a review approved, once main holds it

When a result names no commit, `lervo work done <item-id> --commit <sha>` takes it on that commit, if all of these hold:

- the caller may take the result (`heldResult`): its requester, an agent above, or the owner's delegate;
- the project's main branch holds the commit;
- the reviews approve the commit, under the approvals rule as it stands, including a merge that lands an approved commit.

The record closes with that commit and the main branch as its result, so the record names what was delivered. This holds for every holder, not only the delegate. A requester can meet the same result.

Main must hold the commit. The result named none, so only main can show that the approved work was delivered, as [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md) closes work on `--branch main`. An approved commit on a side branch is refused with `work_take_off_main`, and nothing changes.

Lervo still refuses `--commit` when the result already names a commit (`work_take_has_no_verdict`). A take never replaces a commit the worker named.

**Where the rule lives.** The core decides. `finishWork` takes an `onMain` input and refuses without it. `lervo work done` only reads Git for it, in `readTakeOnMain`. The main branch is the default branch Lervo starts workspaces from: the default a remote advertises (`origin` first), else a local `main` or `master`. A ref counts as main when its local branch, `origin/<branch>`, or a remote branch of that name holds the commit. Lervo asks Git only when a commit is named for a result that names none. When the main branch cannot be told, the command refuses with `work_main_unknown` and changes nothing. It never refuses as off main without looking (rule_71ba2fb3).

When a named merge does not count as landing the approved commit, the refusal names that merge and its reason, as it does for a result's own commit.

### 2. The delegate hands on what the owner holds

ADR-0765 decision 2 gains a fourth move. While the owner holds a record and did not stop it, the delegate may hand the record to an active agent with `lervo work assign <item-id> --to <agent-id>`, as an agent above may. The receiver becomes the record's worker. The change is marked "for the owner".

The delegate still cannot hand on a record the owner stopped or a record the owner does not hold. `lervo work return` on work whose worker is gone stays refused with `work_worker_gone`. Handing the work on is the way to move it.

`lervo work assign <item-id>` reads the project's agents when the owner holds the record, as `done`, `return`, and `drop` do. When they do not read, the command refuses with `agent_registry_unreadable`.

## Consequences

- After this ships, the delegate closes pli_86a2d925 with `lervo work done pli_86a2d925 --commit 5854eaeb9` and hands pli_3274dbe5 to Eren's live conversation.
- A worker that gives its result without naming a commit no longer leaves the record stuck. The commit its review approved closes the record once main holds it.
- An approval of a commit that never reached main does not close the record.

## Verification

- `packages/repository-knowledge/test/work-record-orphan-close.test.ts` replays both records as they stood:
  - The take is refused without the commit, off main, and on a commit no review approved.
  - It succeeds on the approved commit, records the commit and branch, and marks the change for the owner.
  - It never replaces a commit the result names.
  - A requester meets the same rule.
  - The delegate hands the gone worker's record to a live agent, while `return` is refused with `work_worker_gone`.
  - A non-delegate, a stopped record, and a record the owner does not hold are refused.
- `apps/cli/test/work-orphan-close.test.ts` runs `lervo work done` and `lervo work assign` with the real store, agent registry, and Git:
  - The take is refused before the fix branch merges, and succeeds after a fast-forward or a merge commit that lands the fix.
  - An octopus merge is refused with the merge named.
  - The hand-over succeeds, a non-delegate is refused, and `return` is refused.
