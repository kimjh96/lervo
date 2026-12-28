# ADR-1057: Show the owner's messages before none is taken

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0993](0993-name-the-owners-message-when-giving-work.md) (when `none` is taken, and which messages a refusal lists), [work commands](../../../../specifications/knowledge/work-records/commands.md), [Lervo rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md)
Related: [ADR-0882](../0882-carry-the-owners-words-with-handed-work.md), pli_06fcf30803d81607a68921f6, pli_62ef8d1cf98041f1f9c19baa

## Context

ADR-0993 made the agent that gives work name the owner's message it comes from, or say `none`. A command without `--from` was refused with the messages near the work. A command with `none` was taken at once and showed nothing.

After 0.106.6, 347 records that agents gave have no origin. The command was found for 267 of them, and every one said `none` itself. None of those 267 turns saw the list. For the other 80 the command was not found, so how they came to be blank is unknown. An agent's turn often holds no message number, so the agent said `none` without knowing which messages it could name. In a reading of 20 blanks, 6 had a message of the owner's that asked for the work, 3 of them borderline.

The list itself also had a gap. It showed a near record's message only when that record named one. A record given with `none` hid the message that its parent or the record it reviews comes from, so one blank led to the next.

## Decision

**`none` is taken only from an agent that was shown the messages near the work.** `lervo work assign --title` and `lervo workspace start --started-by` answer a plain `none` with `work_origin_unseen` and the same list that a missing `--from` gives. Both refusals name the `none` that is then taken: `none:` and eight hexadecimal digits.

- The digits come from the numbers of the listed messages, and from whether all kept messages read. Lervo keeps nothing about what it showed. When a message comes in between, the digits differ and the new list is shown.
- When every kept message read and none is near the work, plain `none` is taken, because there is nothing to show.
- When the owner's kept messages do not all read, Lervo could not finish the check, so plain `none` is refused also with nothing to list. The refusal says so with `owner_words_unreadable` and gives the `none` that is taken. The answer to that one says it again. The agent decides knowing that a message may be missing, and a store that does not read never stops the work for good.

**A near record without an origin leads to the nearest record above it that has one.** Lervo reads up by parent and by reviewed record, nearest first, at most 16 records with the near one included. The message found is shown with the record it comes from, and can be named. It is never copied into the new record. That stays as ADR-0993 decided, because each copy can only keep an error or add one.

`lervo workspace start` now also counts the record its turn is for as near, as `lervo work assign` did.

No event, field, or schema is new.

## Alternatives

- **Keep the shown list in the store, and take `none` after it.** This needs state per session, its cleanup, and an answer for a session that changes in between. The digits carry the same fact in the command itself.
- **Take `none` with a reason in words.** An agent that has not seen the messages can still write a reason, and nothing can check it.
- **Fill the origin from the record above.** ADR-0993 measured why this fails: 9 of 22 wrong origins were wrong at the first step.
- **Show the owner's newest messages in every turn.** Every turn would pay for it, not only those that give work.

## Consequences

- Work that comes from no message takes a second command whenever a message is near it. An agent that says `none` without reading the list can still copy the digits. Lervo proves that the list was shown, not that it was read.
- The list may still lack the right message: one to another agent that no near record leads to, one older than the caller's 5 newest, or one beyond 16 records.
- Records given before this change stay blank.

## Cost

No model call and no hook work. `none` now reads the kept messages, at most 256, as a missing `--from` already did, and once more for each near record's message that is not among the newest. Records are read by key, at most 16 for each near record, never the whole ledger.

Measured from source on 2026-12-28, over a copy of 256 kept messages, the most the store keeps, on a busy Mac (load average 26), 40 runs each. Every near record in it leads to a message of its own, 16 records up. Before this change, `none` read nothing.

| Near records | Median |    p95 |
| -----------: | -----: | -----: |
|            0 |  68 ms | 133 ms |
|            1 | 155 ms | 237 ms |
|            3 | 367 ms | 544 ms |

The time grows with the near records' messages, because each one reads the kept messages again. The installed command was not measured.

## Verification

- `apps/cli/test/work-named-origin.test.ts`: plain `none` and digits of another list are refused with the list, the digits of the shown list are taken, a new message is shown again, and plain `none` is taken when nothing is near. Kept messages that do not read are refused once and said, and give other digits than the same list read in full. A near record leads to its message by parent and by review, up to 16 records, and the message is not copied.
- `apps/cli/test/workspace-start-work.test.ts`: the same refusal for a started conversation, with the record its turn is for, before anything is made.
- The 6 blanks above were checked against the installed stores, read only, as they stood when each work was given. The list would have shown the message in 4 and not in 1. The other is unknown, because no event says which record its turn was for. This tells what would be shown, not what the agent would choose.
- Installed: blanks before and after the release that holds this change are counted again under pli_62ef8d1cf98041f1f9c19baa. Until then the effect is unknown.
