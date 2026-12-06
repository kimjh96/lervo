# ADR-0737: Judge work records by what they wait for, not by turn ends

Status: `proposed`
Decision date: 2026-12-06
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (rule 2, calls, results), [work records](../../../specifications/knowledge/work-records.md)
Related: [ADR-0730](0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (handed waits), [approvals](../../../specifications/knowledge/work-records/approvals.md)

## Context

On 2026-12-06 one cause produced four kinds of failure. A work record does not say what it waits for. Lervo therefore cannot tell a record that waits as it should from one that stopped. It judges only whether a turn ended and whether the record moved.

| Case                                      | What happened                                                                                                                                                                                                                                                                                                                                                                                        | Where in the code                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Rule 2 on a waiting turn               | Mira, Noel (three times), Haru (twice), and Sena waited for a merge hold or for CI. Their turns ended without moving the record, so rule 2 called them once more and then sent the record up to Yuna.                                                                                                                                                                                                | `endWorkTurn` in `work-record-turns.ts` exempts only work under the record, open reviews of its result, a call still to deliver, and the core's or a handed wait (`waitAtTurnEnd`). A merge hold, a pull request that is not merged yet, and CI are none of these. |
| 2. Owner-held deadlock                    | Yuna sent results back while she waited for them. Rule 2 moved them to the owner, and from there no agent could take them.                                                                                                                                                                                                                                                                           | `heldResult` let only the holder take. #1272 (`0275667e1`) now lets an agent above take for the owner. The climb itself still comes from case 1.                                                                                                                   |
| 3. The same result wakes its holder again | `pli_06d53379` held a second result that Orin's approval did not cover, because an approval without a commit approves only the result present when it was said. Orin's review was closed, so nobody would review again. After each turn for the owner's words, Yuna was called again with the same result: 09:09:00, 09:10:41, 09:12:02, and 09:13:21 on `pli_c9fdfb64`, each `ready` with `urgent`. | `endWorkTurn` compares the shown results only with those this one turn was shown. A turn for the owner's words is shown none, so an unchanged result counts as unseen after every such turn. The ledger keeps no record of what its holder was already shown.      |
| 4. No close on merge                      | Eight results whose commits were on main stayed open with the owner until Yuna closed them by hand.                                                                                                                                                                                                                                                                                                  | A result closes only when its holder takes it or accepts it at a turn end. The core reads what merges landed (`landedBy` in `work-landed.ts`), but only to judge approvals.                                                                                        |

ADR-0700 bounds the fix. Lervo calls no forge, and "Nothing watches or asks". The owner rejected `lervo work wait --pr <number>` on 2026-12-04, because it named a tool Lervo must not depend on.

## Decision

### 1. Each open record has one observed wait

The rules derive, from the ledger and from what Git says, what each open record waits for. Nobody declares it. The rules use the first wait in this order that holds:

| Wait       | Holds while                                                                                                                                                            | Observed from                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `owner`    | The record waits for the owner's answer, or the owner stopped it.                                                                                                      | The ledger.                                       |
| `record`   | Work under the record, or a record it is `--after`, is open.                                                                                                           | The ledger (`waitingFor`).                        |
| `review`   | Its result has an open review.                                                                                                                                         | The ledger (`openReviews`).                       |
| `handed`   | A wait the agent handed holds (ADR-0730). CI and any other external state are handed waits: `lervo work wait --run -- <the agent's own watch>`.                        | The ledger.                                       |
| `landing`  | Its result names a commit, its reviews approve that commit, and the commit is not on the default branch yet. A merge hold and a pull request still open are this wait. | Git, through the core's existing `landedBy` port. |
| `approval` | Its result names a commit that its reviews do not approve, and none of them is open, so nobody will approve unless the holder sends a review back.                     | The ledger (`unapprovedBy`).                      |

None of these reads a forge. A merge counts once the default branch, or its remote copy as of the last fetch, holds the commit. That is the same rule `--branch main` already uses.

`approval` is the case 3 record: the holder must act, so it is shown once and named. It is never shown as a result to take.

### 2. Rule 2 judges only a turn whose record waits for nothing

A turn end on a record with a wait in section 1 is not judged by rule 2. The record stays with its holder, and `again` does not change. The core's own wait for background work (`waitForBackground`) and its limits stay as they are. They cover a turn that waits for something it started without saying so.

A wait does not keep a record forever. A `landing` or `approval` wait that has not changed for 24 hours goes into the owner's list as `waiting_too_long`, with what it waits for. The record does not move. This uses the same bound as a handed wait (`MAXIMUM_HANDED_WAIT_HOURS`).

### 3. A holder is called when its wait changes, not when a turn ends

The ledger keeps, for each open record, the last state of its wait that its holder was shown, as `plan.work.shown` with the record's revision and the wait's state. The core calls the holder only when that state differs:

- A review gives a verdict.
- Work under the record or a record it is `--after` ends.
- A handed wait ends.
- The commit lands.
- A new result arrives.

A turn for the owner's words, or any turn of the holder that was shown nothing, no longer makes a shown result count as unseen. Case 3 is called once, says that the approval covers an earlier result, and names `lervo work return <review>`. It is not called again until something about it changes.

### 4. A result whose approved commit landed closes by itself

When the core reads that a result's commit, or a merge that lands it unchanged, is on the default branch, and every review of the record approves that commit (the existing approval rule), the result closes, whoever holds it, the owner included. Its requester is told in its next call that the result closed because the commit landed. The worker's memory is written once, as for an accepted result.

A result without a commit never closes this way. A result whose reviews do not approve it stays open, with the `approval` wait.

### 5. Events and state

- `plan.work.shown`: `itemId`, `revision`, `agentId`, `workspaceId` (the holder), and `wait`, which is one of `owner`, `record`, `review`, `handed`, `landing`, `approval`, or null. It holds no text and no commit. It is written when a turn is shown the record, and it fails like every work event: a write that fails leaves the call to be made again.
- `plan.work.changed` with cause `landed`: the close of section 4. It has the same fields as `closed`.
- `waiting_too_long`: a reason in the owner's list, not an event.

## Today's cases under this decision

| Case | Under this decision                                                                                                                                                                                                                                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | A worker that waits for a merge hold or a merge has a result with an approved commit, so the record has the `landing` wait. A worker that waits for CI hands its watch with `lervo work wait --run` (ADR-0730, released in 0.88.0). Its turn ends are not judged, nothing climbs, and the call comes when the commit lands or the watch ends. |
| 2    | Results no longer climb while their holder waits. One that is already with the owner closes by itself once its approved commit lands (section 4), and an agent above can still take it (#1272).                                                                                                                                               |
| 3    | `pli_06d53379` has the `approval` wait. Yuna is called once and told to send the review back. Owner-words turns no longer re-show it.                                                                                                                                                                                                         |
| 4    | The eight results close by themselves at the core's next look.                                                                                                                                                                                                                                                                                |

## Consequences

- One function decides the wait of a record. Rule 2, the calls, and the owner's list read it, instead of each repeating its own exemptions.
- The core reads Git for each open result with an unlanded commit at each look. That is bounded by the number of open results. `landedBy` already batches commits and is used for calls.
- Existing records need no migration. A record without `plan.work.shown` is treated as never shown, which calls its holder once.
- Rollback: revert the implementation. The new events stay readable and are ignored.

## Verification

Tests replay each of the four cases from the records named above. Each test fails on the code before this decision:

1. A turn end on a record whose result's approved commit has not landed leaves `again` and `with` unchanged.
2. A result with the owner closes when its approved commit lands.
3. A result whose reviews do not approve it calls its holder once, with `approval`. A later turn for the owner's words does not call again. A new review verdict does.
4. A result whose approved commit lands closes, with cause `landed`, whoever holds it. One without a commit does not.

Orin reviews this decision against the four cases before implementation merges.
