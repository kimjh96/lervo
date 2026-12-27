# ADR-0737: Judge work records by what they wait for, not by turn ends

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (rule 2, calls, results), [work records](../../../specifications/knowledge/work-records.md)
Amended by: [ADR-0789](0789-land-a-record-by-the-heads-its-agent-pushed.md) (a record without a result commit lands by the heads its agent pushed)
Amended by: [ADR-0980](looks/0980-read-only-the-repositories-where-something-may-have-moved.md) (when landing is read), [ADR-1026](reviews/1026-count-a-reviewers-approval-of-a-commit-wherever-it-was-said.md) (a landed head its reviewer approved elsewhere starts no review)
Related: [ADR-0730](0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (handed waits), [approvals](../../../specifications/knowledge/work-records/approvals.md)

## Context

On 2026-12-06 one cause produced four kinds of failure. A work record does not say what it waits for. Lervo therefore cannot tell a record that waits as it should from one that stopped. It judges only whether a turn ended and whether the record moved.

- **1. Rule 2 on a waiting turn.** Mira, Noel (three times), Haru (twice), and Sena waited for a merge hold or for CI. Their turns ended without moving the record, so rule 2 called them once more and then sent the record up to Yuna. In the code: `endWorkTurn` in `work-record-turns.ts` exempts only work under the record, open reviews of its result, a call still to deliver, and the core's or a handed wait (`waitAtTurnEnd`). A merge hold, a pull request that is not merged yet, and CI are none of these.
- **2. Owner-held deadlock.** Yuna sent results back while she waited for them. Rule 2 moved them to the owner, and from there no agent could take them. In the code: `heldResult` let only the holder take. #1272 (`0275667e1`) now lets an agent above take for the owner. The climb itself still comes from case 1.
- **3. The same result wakes its holder again.** `pli_06d53379` held a second result that Orin's approval did not cover, because an approval without a commit approves only the result present when it was said. Orin's review was closed, so nobody would review again. After each turn for the owner's words, Yuna was called again with the same result: 09:09:00, 09:10:41, 09:12:02, and 09:13:21 on `pli_c9fdfb64`, each `ready` with `urgent`. In the code: `endWorkTurn` compares the shown results only with those this one turn was shown. A turn for the owner's words is shown none, so an unchanged result counts as unseen after every such turn. The ledger keeps no record of what its holder was already shown.
- **4. No close on merge.** Eight results whose commits were on main stayed open with the owner until Yuna closed them by hand. In the code: A result closes only when its holder takes it or accepts it at a turn end. The core reads what merges landed (`landedBy` in `work-landed.ts`), but only to judge approvals.

ADR-0700 bounds the fix. Lervo calls no forge, and "Nothing watches or asks". The owner rejected `lervo work wait --pr <number>` on 2026-12-04, because it named a tool Lervo must not depend on.

## Decision

### 1. Each open record has one observed wait

The rules derive, from the ledger and from what Git says, what each open record waits for. The rules use the first wait in this order that holds:

| Wait       | Holds while                                                                                                                                                      | Observed from                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`    | The record waits for the owner's answer, or the owner stopped it.                                                                                                | The ledger.                                                                                                                                                      |
| `record`   | Work under the record, a review of that work, or a record in its `after` list is open.                                                                           | The ledger (`waitingFor`, unchanged).                                                                                                                            |
| `review`   | Its result has an open review.                                                                                                                                   | The ledger (`openReviews`).                                                                                                                                      |
| `handed`   | A wait the agent handed holds (ADR-0730). CI and any other external state are handed waits: `lervo work wait --run -- <the agent's own watch>`.                  | The ledger.                                                                                                                                                      |
| `approval` | It has a result, with or without a commit, that its reviews do not approve, and none of them is open. Nobody will approve unless the holder sends a review back. | The ledger (`unapprovedBy`, which already judges a result without a commit by the results given).                                                                |
| `landing`  | Its result names a commit that its reviews approve, and no ref the default branch can mean holds that commit.                                                    | Git: `merge-base --is-ancestor` against `refs/heads/main` and `refs/remotes/origin/main`, as `branchHolds` in `work-caller.ts` already does for `--branch main`. |

None of these reads a forge. `landedBy` is not used here. It reads what a merge commit given as a result lands unchanged, not whether a commit is on the default branch.

A record without a result that waits for something outside Lervo says so on its record. Nothing is inferred from its title:

- **A merge hold is not a record.** The release merge window (ADR-0725, decision 3, `release-merge-window.ts`) already holds other agents' merges while a release pull request is brought up to date. A hold record adds nothing to that and is not made. The merge holds of 2026-12-06 (Mira `pli_69e5e96b`, Haru `pli_8a3bb189`, Noel `pli_62bc2d6e`) were such records, with no result and no link, so they had no wait. Assigning one `--after` the release record would only remove the climb: it would reach its worker after the hold had lifted.
- **The record that merges waits for the release record.** A worker whose record must wait for a record that is not linked to it, such as its merge for the release record, runs `lervo work wait --for <item-id>`. This adds that record to its record's `after` list, so the record has the `record` wait until it ends. It is the record form of a handed wait. The worker may run it only on its own move as the worker, and only for an open record of the same project that does not wait for this one (`work_circle` otherwise).
- **Anything else is a handed wait.** A pull request's checks are the agent's own watch, handed with `--run`. A merge before a result exists is handed with `--landed` (section 7).

A record without a result that has none of these waits for nothing, and rule 2 judges its turn ends as before. Such a turn did not move its work and said nothing it waits for.

### 2. Rule 2 judges only a turn whose record waits for nothing

A turn end on a record with a wait in section 1 is not judged by rule 2. The record stays with its holder, and `again` does not change. The core's own wait for background work (`waitForBackground`) and its limits stay as they are. They cover a turn that waits for something it started without saying so.

A wait does not keep a record forever. An `approval` or `landing` wait whose state has not changed for 24 hours goes into the owner's list as `waiting_too_long`, with what it waits for. The record does not move. This uses the same bound as a handed wait (`MAXIMUM_HANDED_WAIT_HOURS`).

### 3. A holder is called when its wait changes, not when a turn ends

The ledger keeps, for each open record, the state its holder was last shown: the record's revision and its wait. The core calls the holder only when either differs:

- A review gives a verdict.
- Work under the record or a record it is `after` ends.
- A handed wait ends.
- The commit lands.
- A new result arrives.

`plan.work.shown` is written only when that pair differs from the one last written for the record and holder. The number of these events is bounded by the record's changes and its wait's changes. A turn shown the same pair again writes nothing.

A turn for the owner's words, or any turn of the holder that was shown nothing, no longer makes a shown result count as unseen. Case 3 is called once and says that the approval covers an earlier result. Its review record is closed, since the wait holds only when no review is open, and `lervo work return` refuses a closed record (`work_ended`). The call therefore names a new review of the record: `lervo work assign --to <reviewer> --reviews <item-id> --title <text> --done-when <text>`. The new review is open, so the record's wait becomes `review`. It is not called again until something about it changes.

### 4. Only an owner-held result closes by itself when its approved commit lands

When the core reads that a result's commit is on the default branch (section 1, `landing`), and every review of the record approves that commit (the existing approval rule):

- **The owner holds the result.** It closes, with cause `landed`. No agent is waiting to judge it, and the owner never has to close a landed result by hand.
- **An agent holds the result.** Its wait changed from `landing` to none, so the agent is called once, and the call says the commit landed. The agent judges the record's done-when itself, which may ask for more than a merge, such as `pli_cb1b5c42`'s screenshot of the real app. It takes the result with `lervo work done` or sends it back.

A result without a commit never closes this way.

### 5. When the core sees a merge

The core reads `landing` at each look it already makes: when the event store changes (every turn end, hook, and work command writes to it), and at the time `nextRecordTime` names. It adds no timer and runs no `git fetch`. A merge made on the forge is therefore seen only after some fetch updates `refs/remotes/origin/main`. Agents fetch when they merge, rebase, or check out main, and `lervo work done --branch main` already tells an agent to fetch when its copy is old. Until such a fetch, the record keeps its `landing` wait and calls nobody. If no fetch comes for 24 hours, `waiting_too_long` puts it in the owner's list (section 2).

### 6. Events and state

- `plan.work.shown`: `itemId`, `revision`, `agentId`, `workspaceId` (the holder), and `wait`, which is one of `owner`, `record`, `review`, `handed`, `approval`, `landing`, or null. It holds no text and no commit. It is written only as section 3 says. A write that fails leaves the call to be made again, as for every work event.
- `plan.work.changed` with cause `landed`: the close of section 4 for an owner-held result. It has the same fields as `closed`.
- `plan.work.changed` with cause `waits_for`: `lervo work wait --for` adding a record to `after`.
- `waiting_too_long`: a reason in the owner's list, not an event.

### 7. A wait for a commit to land

Added 2026-12-17 (`pli_182d0b7e`). A record without a result that waits for a commit to reach main hands `lervo work wait [<item-id>] --landed <commit>`. It is a handed wait of kind `landed` (ADR-0730) with a 24-hour deadline, and it goes alone: with `--run`, `--until`, `--within`, `--for`, or a program it is `work_usage`. Git resolves the name to the full commit. A name Git does not know fails with `work_commit_unknown`, which says to fetch, and a commit a ref of section 1 already holds fails with `work_commit_landed`. `plan.work.waiting` carries `on: landed` and `commit`, the full SHA; no other wait carries a commit.

At each look of section 5, before waits that ran out end, a held `landed` wait whose commit a ref of section 1 holds ends `met` and calls its worker once, even after the deadline. A ref answers only when `merge-base --is-ancestor` exits 0 or 1; a commit no ref answers for is unknown, never "not held" (`pli_20e2ba47`). `--landed` refuses it with `work_default_branch_unknown`, and nothing closes on it. At the deadline the wait ends `timeout`, or `lost` when its commit is unknown, and calls the worker once, never as a step of rule 2. Like `landing`, it sees a merge only at the first look after some fetch.

## Today's cases under this decision

- **Case 1.** No hold record is made; the release merge window holds merges. The record of whoever merges runs `lervo work wait --for <release record>` and has the `record` wait until the release record ends. A worker with an approved result whose commit is not merged has the `landing` wait. A worker that waits for CI before a result hands its watch with `lervo work wait --run` (ADR-0730, in 0.88.0). None of their turn ends is judged, and nothing climbs.
- **Case 2.** Waiting records no longer climb. A result already with the owner closes by itself once its approved commit lands (section 4), and an agent above can still take it (#1272).
- **Case 3.** `pli_06d53379`'s second result has no commit, and its review approved only the first, so it has the `approval` wait. Yuna is called once and told to open a new review with `--reviews`. Owner-words turns no longer re-show it.
- **Case 4.** The eight owner-held results close by themselves at the core's first look after their commits are seen on `origin/main`.

## Consequences

- One function decides the wait of a record. Rule 2, the calls, and the owner's list read it, instead of each repeating its own exemptions.
- At each look the core runs one `merge-base --is-ancestor` per open result with an approved, unlanded commit, against at most two refs. That is bounded by the number of such results.
- A merge hold is no longer a record. A record that waits for another must say so with `--after` or `lervo work wait --for`. Plain work that says nothing it waits for still climbs.
- Existing records need no migration. A record without `plan.work.shown` is treated as never shown, which calls its holder once.
- Rollback: revert the implementation. The new events stay readable and are ignored.

## Verification

Tests replay each case from the records named above. Each test fails on the code before this decision:

1. A record whose worker ran `lervo work wait --for <release record>` does not climb while that record is open, and its worker is called once when it ends. `--for` is refused on a record that is not the caller's move, and on one that would wait for itself through the chain. A plain record with no wait still climbs.
2. A turn end on a record whose approved result commit is not on `origin/main` leaves `again` and `with` unchanged.
3. A result without a commit that its review approved only before it was given has the `approval` wait. It calls its holder once. A later turn for the owner's words does not call again. `lervo work return` on the closed review is refused with `work_ended`, while `lervo work assign --reviews` opens a new review, and the record's wait becomes `review`. Its verdict calls the holder again.
4. When an approved result commit reaches `origin/main`, a result the owner holds closes with cause `landed`. A result an agent holds is not closed, and its holder is called once. A result without a commit does not close.
5. `plan.work.shown` is not written again for the same revision and wait.
6. `lervo work wait --landed` on a real repository holds the record until a merge brings the commit to main, then ends `met` once, also at a look past the deadline; without the merge it ends `timeout` at the deadline, or `lost` when no ref answers. It refuses each commit section 7 refuses, with its code.

Orin reviews this decision against the four cases before implementation merges.
