# ADR-0905: Send a new result without a commit back to its worker

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (rule 2, what is new for sending back), [work commands](../../../../specifications/knowledge/work-records/commands.md) (`return`), [work records](../../../../specifications/knowledge/work-records.md) (test 10)
Related: [ADR-0765](../0765-let-the-owners-delegate-act-on-what-the-owner-holds.md), pli_6cff68a46064472ee7ebebef

## Context

Rule 2 sends work that does not move one step up. For sending back, only a new commit was new, because a result and its return could otherwise go on forever.

Work that changes no code has no commit: an investigation, a text, a design, and most reviews. Its second send-back therefore always went up, even when the worker had answered the first one with a new finding. On 2026-12-23 Noel gave a new finding on pli_1d64b399, and Yuna's send-back at 05:42:36Z went to the owner's list. The owner got work that only its worker could do.

A read-only pass over every work record change in the `lervo` project's event store on 2026-12-23 found:

| What                                                                                         | Count |
| -------------------------------------------------------------------------------------------- | ----- |
| Send-backs that went up although a result without a commit had been given since the last one | 19    |
| Of those, to the owner                                                                       | 4     |
| Records sent back at least once                                                              | 669   |
| Of those, sent back at most three times                                                      | 652   |

## Decision

**A result without a commit that was given since the last send-back goes back to its worker, at most three times for each sender.** The next send-back by that sender goes one step up, as before.

- Sending back takes the result off the record. A result on it was therefore given since, and no text needs to be compared.
- The bound is `SEND_BACKS_WITHOUT_A_COMMIT` in `packages/repository-knowledge/src/work-record-answers.ts`. Lervo cannot tell whether a new finding is better than the last, so the bound is what ends a loop.
- A problem reported with a reason and without a commit (`lervo work done --problem` with no `--commit`) is also a result without a commit. It comes back up to three times too, and counts toward the same bound.
- A new commit starts the count again, as it already did.

**Everything else in rule 2 stays.** A second send-back goes up at once when no result was given since the first, or when the result names a commit that is not new. A sender whose send-back went up to the owner is still refused with `work_with_owner`.

The count is kept in `sentBack.by`, which now names a sender once for each send-back. The event's schema does not change, and a release that reads such a record only asks whether a sender is in the list.

## Rejected

- **Compare the text of the results.** Two texts nearly always differ, so everything would be new and nothing would end the loop.
- **No bound.** Two agents could send the same work back and forth without end.
- **Tell work without code by its title or kind.** The record does not say it, and a guess would be a special case.

## Consequences

- A worker who gives code work without naming its commit also gets it back up to three times. Before, that went up at the second.
- Work that does not get better reaches the agent above two send-backs later than before.

## Verification

- `packages/repository-knowledge/test/work-record.test.ts`: three new results go back and the fourth goes up; the same commit goes up at the second; a new commit starts the count again; each sender is counted alone.
- `apps/cli/test/work-command-send-backs.test.ts`: the same through `lervo work done` and `lervo work return`.
- Installed CLI 0.105.8, on 2026-12-23: `lervo work` run as two hired agents in a scratch repository, one record for each row.

  | Before each send-back, the worker gave    | Went back to the worker | Went up to the owner |
  | ----------------------------------------- | ----------------------- | -------------------- |
  | A new result without a commit             | first three             | fourth               |
  | A problem with a reason, without a commit | first three             | fourth               |
  | A result with the same commit             | first                   | second               |

  After each record went up, the sender's next send-back was refused with `work_with_owner`.

- Not measured: how many send-backs still go up in real work on the installed product. The trial had no live conversations, and each record had one sender with only the owner above it.
