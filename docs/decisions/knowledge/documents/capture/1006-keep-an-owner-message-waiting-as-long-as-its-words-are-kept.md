# ADR-1006: Keep an owner message waiting as long as its words are kept

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (the capture queue holds 256 ordinary records instead of 32, and what it gives up is counted and shown)
Related: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (messages of an open record wait together), [ADR-0451](../../repository/canonicalization/0451-keep-terminal-hooks-off-the-developer-critical-path.md) (the hook budget)

## Context

Lervo reads the owner's messages for rules in the background. Until then each message waits in a queue of at most 32 ordinary records. When a message came to a full queue, the oldest one was removed before the new one was written. No count, event, or attention item said so. A rule in the removed message was never captured, although its words stayed among the 256 owner turns kept for quoting.

The bound dates from ADR-0467, when a message was read within minutes. Since ADR-0702 the messages of an open work record wait together, so a busy day fills the queue. On 2026-12-26 at 15:46Z the axli queue held 28 unread messages, the oldest from 14:42Z. Whether a queue ever passed 32 is unknown, because nothing recorded it.

## Decision

1. **One bound for waiting and for keeping.** The queue holds as many ordinary records as Lervo keeps owner turns (`MAXIMUM_OWNER_TURNS`, 256). A message does not leave the full queue while its words are still kept by count.
2. **Write, count, then remove.** The new message is written first. Then the oldest ordinary records past the bound are counted, and only then removed. When the count cannot be written, the failure is thrown and nothing is removed. The next message tries again and counts all of them.
3. **Show the count.** Attention lists `owner_turns_unread` with the number and the first time, for the 7 days an owner turn is kept after the last one. It never holds text. A count that cannot be opened is shown as unknown, never as none.
4. **A question about waiting reads one record.** `Stop` and the resident's admission checks ask only whether an assessable message waits. They stop at the first one, so their cost does not grow with the bound.

## Options left out

- **Only count, and keep 32.** The owner would learn of the loss, and the rule would still be lost.
- **No bound.** A queue that nothing reads would grow without limit on the owner's disk.
- **Read the kept owner turns instead of a queue.** One list would do, but the queue carries the retry, wait, and record state of each message. That is a larger change than this loss needs.

## States, privacy, and failure meaning

- New private file `unread-owner-turns.json`: `count`, `since`, `lastAt`. It is 0600 and Git-ignored.
- New attention kind `owner_turns_unread`. No event changes.
- Two messages in the same moment can count as one, so the number is a lower bound.
- A process killed between counting and removing counts the same message again at the next message.
- Up to 256 messages rest in the queue instead of 32, for the same 24 hours and with the same file modes.
- After a rollback, older code gives up all but 31 waiting messages at the next message and says nothing.

## Not covered

- A message still expires 24 hours after it was queued, unless it is renewed. The cycle event counts it as `expiredCount`; attention does not show it.
- The number of messages a cycle reads does not change, so a longer queue takes longer to empty.

## Verification

Three tests in `instruction-capture-owner-turn.test.ts` fail on the code before this decision and pass after it: the 33rd message, the count past the bound, and a count that cannot be written.

Old and new code ran in turns in one source run in temporary folders, 100 times each, at a load average of 39 to 53:

| Waiting messages | Code   | Queue a message, p50 / p95 | Ask whether one waits, p50 / p95 |
| ---------------- | ------ | -------------------------- | -------------------------------- |
| 0                | before | 2.3 / 10.2 ms              | 0.3 / 0.8 ms                     |
| 0                | after  | 2.4 / 7.8 ms               | 0.2 / 0.9 ms                     |
| 31               | before | 8.4 / 30.5 ms              | 4.7 / 12.7 ms                    |
| 31               | after  | 2.3 / 17.7 ms              | 0.3 / 0.9 ms                     |
| 255              | after  | 3.5 / 19.5 ms              | 0.5 / 1.4 ms                     |

Listing all 255 messages, which the background stage does and `Stop` does not, took 70.0 ms at p50 and 174.2 ms at p95 at a load average of 41. Queueing a message past the bound of 256 was not timed.

Nothing was measured on an installed build.
