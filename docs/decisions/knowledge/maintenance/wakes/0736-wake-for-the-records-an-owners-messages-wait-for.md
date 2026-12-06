# ADR-0736: Wake for the records an owner's messages wait for

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0727](0727-wake-the-resident-only-for-changes-that-give-a-cycle-work.md) (which work-record changes enter the fence)
Related: [ADR-0702](../../documents/capture/0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md), [pull request #1277](https://github.com/kimjh96/lervo/pull/1277) (ADR-0735), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

ADR-0727 let `plan.work.changed` into the resident's fence while an owner's messages wait for their open work record, because a record's change can release them. It expected such waits to be rare.

On 0.87.0, which carries ADR-0727, the `lervo` resident still ran a full cycle about every 84 seconds. From the worker's start at 05:14:52Z on 2026-12-06 it ran 126 `lervo` cycles in about 10,600 seconds and spent 68% of that time inside them, so it never idled long enough to return memory between cycles. Its `instruction-capture/exchange-wait.json` existed through the whole window: the owner writes in open records almost all day. From 06:00Z to 06:20Z, the only events that moved the fence were 69 `plan.work.changed`, one `assignment.cancelled` pair, and two convergence restarts. Most `plan.work.changed` events were teammates' work moving between agents, which releases no owner message.

An owner's waiting messages are released only when their own record leaves `open` (ADR-0702). A change to any other record gives the capture stage nothing.

## Decision

- **The file names the records.** When the capture stage groups the owner's messages, `exchange-wait.json` also names the open records whose messages wait, at most 64.
- **The fence reads their states.** While the file names records, `plan.work.changed` stays out of the event head. The fence and the wake key instead carry each named record's state, read from the store's work ledger. That read is incremental and reused per store. So a change to a waiting record wakes the resident, and a change to any other record does not.
- **Fallback when the records are unknown.** The file may name no records: an earlier release wrote it, more than 64 records wait, or it cannot be read. Then every record change counts, as under ADR-0727.
- **What still wakes it.** A new owner message reaches the capture queue, which the fence already lists. The quiet-time release still wakes the resident through `localWakeAt`.

## States, privacy, and failure meaning

- `exchange-wait.json` gains an optional `records` array of work-record IDs (`pli_` and 24 hex digits). It carries no message text. The file stays 0600 private state.
- No event, event field, or failure code is added.

## Consequences

Teammates' work-record bookkeeping no longer wakes the resident while the owner waits on a record of their own. The remaining wakes in that window were the two convergence restarts after source changes, and the release of a waiting record. Whether the resident now idles between them must be measured on the release that carries this decision and ADR-0735 (#1277).

## Verification

Both cases below fail on origin/main.

`capture-exchange-fence.test.ts`, with real work records in a SQLite store:

- While the file names the owner's record, a teammate's work changing hands leaves the wake key unchanged, and closing the owner's record changes it.
- A file without `records` counts every record change. With no file, no record change counts.
