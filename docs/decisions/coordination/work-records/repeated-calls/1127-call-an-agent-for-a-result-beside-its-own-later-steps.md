# ADR-1127: Call an agent for a result beside its own later steps

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (the call when all the work under a record ended), [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (that a result under the record calls nobody by itself: it does once only its worker's own steps are left)
Related: [what a record waits for](../../../../specifications/knowledge/work-records/observed-waits.md), [ADR-1085](1085-call-an-agent-again-only-for-what-is-new-to-it.md), [ADR-0731](../0731-name-the-record-behind-every-next-step-at-turn-end.md), `pli_e76f9a99`

## Context

A result reaches its requester with the call of the record it is under. That call waited until nothing under the record, and nothing it comes after, was open. So a result also waited for steps the requester held itself, such as a look a day after a release. Such a step moves only when its holder does, and nothing told the holder.

On 2026-12-29 two approvals for Eren came at 19:53Z and 20:23Z. One record came after a step of Eren's own that waited, and the other had Eren's own count for a day under it. No turn opened for either. The next one opened at 21:32Z, because Yuna gave new work.

ADR-0731 asks agents to put their later steps on records, so this happens more often as they do. The store shows the results that came back while only the requester's own steps held the call, over the seven days before 2026-12-29T22Z:

| Repository      | Results | Held by own steps | Median silence | 90th percentile | Longest | Over 1 hour |
| --------------- | ------- | ----------------- | -------------- | --------------- | ------- | ----------- |
| This repository | 2,255   | 99                | 0.18 h         | 2.64 h          | 17.5 h  | 21          |
| Second project  | 1,376   | 16                | 0.72 h         | 12.3 h          | 20.0 h  | 6           |

## Decision

**When everything a record still waits for is its worker's own to move, another agent's result calls the worker at once.** `waitsForOthers` in `packages/repository-knowledge/src/work-record-links.ts` says whether anybody else still owes something there. `callWaiting` writes a call for each such result, and `agentCallBlock` alone decides when it goes out.

- While another agent, or the owner, still owes something there, the call waits as before and then brings every result. It also goes out when that agent's work is dropped or put aside without a result. A problem still calls at once.
- The record goes on waiting for the worker's own step after the call. Rule 2 does not judge it as stopped.
- A step that the worker ends itself, and a result that it takes itself, call nobody by this rule.
- A wait the worker handed Lervo for its own step does not hold the call. The result is news the wait did not know of.
- The worker's own means this conversation's. A step that the same agent holds in another conversation counts as somebody else's, since only a turn there moves it, so a result waits for it as for any other agent's work.
- **A call for a result goes with the result** (2026-12-31, `pli_b5b512e1`). A call written while another agent still owes work can wait long enough for the worker to take the result in a turn that is already running. When the worker's own act, taking a result or ending or dropping work, leaves the call to come with nothing but ends the worker made itself, the same write withdraws it (`bringsOnlyOwnEnds` in `packages/repository-knowledge/src/work-record-taken.ts`). A call that also brings words, an answer, a problem, the end of a wait, a push that landed, another result, or an end somebody else made stays. The result of work the record waits for is such an end, also while the agent that asked for that work has not taken it. A record with nothing left under it is judged at the turn's end as before, so none is left silent.

## Consequences

- In the seven days above the rule would have added at most 115 calls in the two repositories. Fewer are expected, since some of these results came while their requester was already at work.
- A worker with several reviews still gets one call for all of them.

## Rejected alternatives

- **Ask agents not to put later steps under the record.** ADR-0731 asks for those records, and a forgotten rule would again be silent.
- **Call for every result at once.** A record with three reviews would start three turns, each with a part of the answer.
- **Look at the records on a timer for results nobody was told of.** ADR-0700 has no such timer, and the cause is in the decision to call.

## Verification

- `packages/repository-knowledge/test/work-record-result-beside-own-step.test.ts` holds both shapes of 2026-12-29, a step that waits for a time, a second agent that still owes work or whose work is dropped, and the changes that must call nobody.
- `packages/repository-knowledge/test/work-record-taken-result.test.ts` holds the withdrawn call and each kind of news that keeps one. In 4,000 random orders in which agents also take results by command, 477 of them, the calls that brought only ends the worker made itself went from 18 to 1, and that one told of the worker's own step, not of a result. The results nobody was told of stayed at 0.
- `packages/repository-knowledge/test/work-record-random.test.ts` still finds every open record with somebody.
- After a CLI release holds this, count the same results with the same script over a day. A result held by the worker's own steps alone means the decision does not work.
