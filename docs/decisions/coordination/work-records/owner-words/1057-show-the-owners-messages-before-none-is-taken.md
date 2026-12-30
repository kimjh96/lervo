# ADR-1057: Show the owner's messages before none is taken

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0993](0993-name-the-owners-message-when-giving-work.md) (when `none` is taken, and which messages a refusal lists), [work commands](../../../../specifications/knowledge/work-records/commands.md), [Lervo rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md)
Amended by: [ADR-1141](1141-show-the-owners-messages-for-each-work-given-with-none.md) (the digits after `none:` also come from the work's title)
Related: [ADR-0882](../0882-carry-the-owners-words-with-handed-work.md), pli_06fcf30803d81607a68921f6, pli_4a87781eb6b64266fdc0ddc4, pli_b36f65575c7ea17330e2848b, pli_62ef8d1cf98041f1f9c19baa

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

**A record above shows the message of the time its step was made.** The record of an owner's message names the newest message that joined it, so its origin may have been said after the step below it was given. When the climb reaches such a record, Lervo shows the newest kept message that joined it no later than the record straight below was made. The line says that it is the newest of that time Lervo could read, not that the step came from it: a message that joined in between may never have been kept. It never shows the later one. The ledger says which messages joined the record, so a kept message is found by its number alone: also when its kept words name no agent, and however much the owner wrote to that agent since. When no such message is kept, the refusal names both records with `owner_words_origin_unknown`. It says that the owner wrote there again only when a kept message joined the record after the step. When no message that joined it is kept, it says that the times are unknown. When kept messages did not all read, Lervo cannot know that a message or its words are not kept, so it says that they may be among the kept ones it could not read. With nothing else to list, plain `none` is still taken, and the answer says the same. A near record that is itself the owner's shows its newest message, because the new work is given now.

**Every refusal of `--from` shows the list.** `work_origin_unknown` and `work_origin_unread` list the messages near the work too, so the `none` they name is taken as it stands. When a record above names the message now, but the message is not kept and so may be newer than the step, `work_origin_unknown` says that. It does not say that no record names it.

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
- A blank with nothing near it still passes with plain `none` and no list. Replayed over the installed stores for the blanks since 2026-12-26 12:00 UTC, that is 172 of 374 in one project and 67 of 302 in the other. In 5 of the 172 the answer says that the message of that time is unknown. The numbers are approximate, because only 7 days and 256 messages are kept.
- In the same replay, 29 climbs in the first project led to a record with an origin, and 19 of them reached an owner's record that names a later message now. The message of that time was found for 2 of the 19. Their kept words name no agent, so a lookup by agent missed them. For the other 17 it is no longer kept, so Lervo says unknown. In the other project it was 2 of 5, and the message of that time was found for both.
- When the owner's record was joined by a message that was never kept, an older kept one is shown. Nothing kept tells the time of the missing one, so the line claims only that it is the newest Lervo could read. In the installed stores on 2026-12-28, no message that joined a record since the oldest message still kept was missing: 0 of 218 in one project and 0 of 256 in the other. Earlier ones cannot be checked.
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

- `apps/cli/test/work-named-origin.test.ts`: plain `none` and digits of another list are refused with the list, the digits of the shown list are taken, a new message is shown again, and plain `none` is taken when nothing is near. Kept messages that do not read are refused once and said, and give other digits than the same list read in full. A near record leads to its message by parent and by review, up to 16 records, and the message is not copied. A message that joined the owner's record after the step was made is not shown: the one of that time is, also behind more than 8,000 characters of later words and when it names no agent, or Lervo says it is unknown and whether the owner is known to have written since. An older message is not said to be what the step came from when a newer one was never kept, and nothing is said to be not kept when a kept message did not read. The `none` that `work_origin_unknown` names is taken.
- `packages/repository-knowledge-runtime/test/owner-words-to.test.ts`: messages wanted by number are all given, newest first, whoever they were to and beyond the total bound.
- `apps/cli/test/workspace-start-work.test.ts`: the same refusal for a started conversation, with the record its turn is for, before anything is made.
- The 6 blanks above were checked against the installed stores, read only, as they stood when each work was given. The record each turn was for comes from the session of the change and the last `plan.work.called` with that session's digest. The list would have shown the message in 4 and not in 2: there the turn's record leads to another message, and no near record leads to the right one. This tells what would be shown, not what the agent would choose.
- Installed: blanks before and after the release that holds this change are counted again under pli_62ef8d1cf98041f1f9c19baa. Until then the effect is unknown.
