# ADR-1160: Let the worker finish work that went up

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (rule 2: who may give the result of work that went one step up)
Related: [ADR-0768](../0768-call-the-owners-delegate-on-what-the-owner-holds.md), [ADR-0771](../0771-close-orphaned-work-on-the-approved-commit-main-holds.md), [calls that reach a turn](../../../../specifications/knowledge/work-records/reach.md), `pli_bd589fe0`

## Context

Rule 2 of ADR-0700 sends work one step up when its worker's turn ended twice without a result. Whoever has it then decides: give it back, give it to another agent, or drop it. The rule is right about work that stopped. It also catches work that did not stop, such as a day's measurement that ended two turns with nothing to commit.

`lervo work done` accepted a result only from the party the record was with. So the worker, which still did the work, was refused with `work_not_yours` until somebody gave the record back by hand. No document asks for that refusal. The worker could `drop` its own record but not finish it.

On 2026-12-30 at 20:00:01Z `pli_b5b512e1`, a record Remi had given itself, went up to the owner. The product owner gave it back at 00:56:42Z on 2026-12-31, and Remi closed it with its result ten minutes later. For five hours the owner's list showed the work as stopped.

Over the seven days to 2026-12-31T00:57Z, the records of two projects show 24 pieces of work that went up without a result or a question, one here and 23 in the second project. Five of them went to the owner.

| What came next                                    | Records |
| ------------------------------------------------- | ------- |
| Given back, and the result came within 15 minutes | 1       |
| Given back, and the worker went on for longer     | 17      |
| Dropped by whoever it went up to                  | 3       |
| Dropped by its own worker, 20 hours later         | 2       |
| Still with the owner                              | 1       |

So rule 2 mostly caught work that had not ended. Only the first row is known to have been finished work. Whether the two that their worker dropped were finished is unknown, and so is how often a worker was refused.

## Decision

**Work that went up is still its worker's to finish.** While a record has left its worker with no result, no question, and no stop by the owner, `lervo work done` by its worker is taken as if the record were still with it. The match is by agent, as for the agent's other results, so any of its conversations may give it. `wentUp` in `packages/repository-knowledge/src/work-record-asker.ts` says which records these are.

- The result goes where it always goes: to the requester, or it closes the record when the worker or the owner asked for the work. The records that waited for it go on.
- Every other condition of a result holds: open work under the record (`work_waits`), a review's verdict (`work_verdict_needed`), and the approvals of reviewed work (`work_not_approved`).
- Once whoever has the record gave it to another agent, that agent is the worker, and the first one is refused.
- A question asked of another agent, a result already given, and work the owner stopped are refused as before.

The worker's own list says so beside such a record (`wentUpHint` in `apps/cli/src/work-own-records.ts`), since nothing calls the worker for it.

Rule 2 itself does not change. Work still goes up at the second end that brings nothing, and calls the same parties.

No event, field, or cause is new. The change is `done` or `closed`, and its `by` is the session that ran the command. Privacy: item and agent IDs only. Failure meaning: a reader from before this change folds the same records.

## Consequences

- Finished work leaves the owner's list with its result, without anybody moving the record first.
- An agent above that is deciding about the record may find it finished. The result calls it, also when its turn for the record was running: that turn's end leaves the record with it, and the next turn shows the result. A turn that was told the result at a tool call takes it or sends it back itself (pli_7c7f2b7e). Without that call, rule 2 read the end as a turn that brought nothing and sent the finished work to the owner.
- An agent above that hands the record to somebody else after the result came takes the result off without a word, as `lervo work assign <item-id> --to` already did with any result.
- Work whose worker is gone, or never comes back to it, still waits for the one it went up to.

## Rejected alternatives

- **Count more turns before work goes up.** Work that really stopped would stay silent longer, and long measurements would still reach the bound.
- **Give the record back to its worker by itself.** The worker was already called again with nothing new. A third call would loop, which rule 2 exists to prevent.
- **Let the worker take the record back without a result.** That would undo rule 2 for work that does not move.

## Verification

- `packages/repository-knowledge/test/work-record-raised-result.test.ts` holds a result given after the record went to the owner and to an agent, from both conversations of the worker, for a review, and with work after it, and each refusal that stays.
- `apps/cli/test/work-went-up.test.ts` does it with the real command and store, and reads the worker's list.
- `packages/repository-knowledge/test/work-record-random.test.ts` still finds every open record with somebody.
- After a CLI release holds this, count for seven days how many records that went up ended with their worker's result and nobody's hand between, beside the numbers above.
