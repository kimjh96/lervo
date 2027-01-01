# ADR-0566: Fence every durable convergence write exactly

Status: `accepted`
Decision date: 2026-11-15
Amends: [ADR-0461](0461-drive-resident-runtime-service-work-from-changes-not-timers.md) (which source checks guard effects)
Amended by: [ADR-0976](../../knowledge/maintenance/cycle-observation/0976-await-the-checks-that-guard-no-write.md) (decision checks and verification evidence await their capture; which awaits may follow an exact fence)

## Context

Background knowledge convergence guards consequential effects with source fences: a complete capture of the repository compared with the snapshot a convergence state is bound to. Every fence was a complete capture, but they guarded different things. Some guarded a write; most only decided whether work was worth doing. Captures were 53.8 % of the Git processes in the slowest knowledge-runtime tests, so cheaper decision checks need a precise line between the two kinds.

Two adversarial reviews, each reproduced as failing tests, showed where the line was not yet drawn:

- Durable writes followed a decision check with no fence of their own: the provider observation and its usage event, normalization subset candidates, route classification records, private workspace writes, and the practice root applies. Each was safe only because every check happened to be a complete capture.
- Some exact fences were followed by unrelated awaits before their write: candidate resolution's listing, target preflight's ledger read and synchronization's own Git reads, and the capacity retirement's restore.
- The settled-output commit fenced the snapshot and then selected, formatted and staged after several awaits, so a file edited in between was committed unreviewed.

## Decision

- Every source check is **exact** or **current**. An exact fence is a complete capture taken now, with no unrelated await before the write it guards. A current check may later answer from a validated observation.
- Every durable write reachable between a current check and the next exact fence gets an exact fence immediately before it, unless no later step trusts it without checking its source binding again. The [source fence specification](../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/source-fences.md) holds the classification and the census of every such write.
- Functions that read Git after a fence and then move a ref take a fence callback and run it immediately before each ref write.
- The settled-output commit keeps `git add -A -- <paths>` and `git commit --only -- <paths>`. Every await of its selection, formatter lookup and formatting now runs first; then an exact fence runs immediately before `git add`. It accepts only the bound snapshot plus the formatter's own effects, each binding a formatted path to exactly the bytes the formatter wrote. On a refusal, a formatted file is restored only while it still holds those bytes; a file the developer edited or deleted since stays as it is. The stage receipt approves the same formatter bytes, never whatever the file holds after the commit.
- An exact fence proves that source bytes, HEAD and the changed-path set equal the bound snapshot. Refs other than HEAD, the index and Git config are outside it: every integration ref move is a compare-and-swap on its old value, and the settled-output commit is path-limited (`commit --only`).

Every check still captures in full; this decision changes no trust.

## Events, state and failure meaning

No new event or state. `source_bytes_changed` keeps its meaning. A settled-output commit whose staging fence refuses writes nothing to Git and restores only the formatted files nobody has changed since.

## Verification

- `test/effect-fence-exact-sweep.test.ts`, `test/effect-fence-candidate-sweep.test.ts`, and `test/effect-fence-decision-sweep.test.ts` drive full convergences with a session that always answers "unchanged" and observe sources, refs, private state, content-store artifacts, checkpoints, private workspaces and events. Every edit must be refused by the very fence that saw it, and nothing durable may follow.
- `test/effect-fence-await-gaps.test.ts`, `test/effect-fence-await-gaps-integration.test.ts`, `test/knowledge-output-commit-fence.test.ts`, `test/document-route-classification.test.ts` and `test/practice-root-apply-fence.test.ts` edit inside each await between a check and a write. Each failed before this decision.
- `test/effect-fence-sweep-harness.test.ts` checks the sweep's own detection.

## Known pre-existing races

These windows existed before this decision and stay out of its scope:

- **Edit during staging.** An edit to a selected output after the staging fence, while `git add` and `git commit --only` read the working tree, is committed unreviewed. The window runs from the fence through the end of `git commit`.
- **Formatter over a developer edit.** The formatter reads, formats and writes each target file in turn. A developer edit to that file between the formatter's read and its write is overwritten. If `git add` or `git commit` then fails, the restore writes the pre-format content back over any edit made after formatting; only the staging fence's refusal compares before restoring.
- **Glob pathspecs.** `git add -A -- <paths>` and `git commit --only -- <paths>` read each path as a pathspec, so a selected `x[A].md` also matches `xA.md` and can stage and commit it. Follow-up: run both calls with `GIT_LITERAL_PATHSPECS=1` and test a selected path that contains glob characters next to a file it would match.
- **Detached HEAD or branch switch.** `git checkout --detach` or a branch switch between the staging fence and `git commit` commits on whatever HEAD then names; the post-commit parent check returns an empty result but does not undo the commit.

## Consequences

Each full convergence runs more exact captures than before, because the newly fenced writes each take one.

## Follow-up: no capture under the write lock (2026-12-26)

The settlement and the opening of an obligation took their exact fence inside the event store's write transaction. On the owner's Mac one such capture took 44.6 seconds in the installed 0.106.2. No event was written to that store for 41 seconds, four saves of turn ends failed with "database is locked", and one turn end was 16.2 seconds late. Over that day 470 of these captures held a store's lock for 514 seconds in all (host logs, 2026-12-25 08:49Z to 2026-12-26 08:49Z, six repositories).

Both fences now run right before the transaction, with no await in between. The lease and the authority are still checked inside it. The [source fence specification](../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/source-fences.md) says why this proves no less. Measured from source with real captures of this repository under load 33 to 45, eight obligations a run in the order before, after, after, before: another process's longest wait to write had a median of 7,475 and 785 ms before and 13.5 and 11.9 ms after. The installed effect is not measured yet. What remains: the capture still stops its own process's event loop, and a source edited by another process while the settlement waits for the lock is observed only by the next discovery.

## Follow-up: the usage record of a call needs no fence (2026-12-31)

The usage event of a review call stood behind the exact fence with the provider observation. So a call that failed, ran past its time, or answered after the source had moved left no record of what it spent, and a sum of the records did not say that calls were missing. How many calls went unrecorded that way is unknown, because nothing else counts them.

The record is now written as soon as the call ends, before the fence (`packages/repository-knowledge-runtime/src/knowledge-call-usage.ts`). It binds no source content: the tokens are spent whatever the source holds by then, and no later step reads the source from it. The provider observation and the review cache keep their exact fence. The [record's contract](../../../specifications/execution/events-and-privacy/event-envelope-compatibility/payload-contracts/resource-usage-recorded.md) says which calls leave one.
