# ADR-0993: Name the owner's message when giving work

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0882](../0882-carry-the-owners-words-with-handed-work.md) (where new work's origin comes from, and what a record without one shows), [ADR-0657](../../conversations/agent-organization/0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) (`lervo workspace start --started-by` also needs `--from`), [ADR-0700](../0700-call-agents-only-when-work-changes.md) (an identical request is shown the open record only when it names the same message), [work records](../../../../specifications/knowledge/work-records.md), [work commands](../../../../specifications/knowledge/work-records/commands.md), [Lervo rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md)
Amended by: [ADR-1057](1057-show-the-owners-messages-before-none-is-taken.md) (`none` is taken only once the messages near the work were shown, and a near record without an origin leads to one above it)
Related: [ADR-0826](../0826-keep-the-work-ledger-fold-as-rows-read-by-key.md), pli_62ef8d1cf98041f1f9c19baa, pli_9c0d8fed169757226d507229

## Context

ADR-0882 gave each work record an `origin`, the owner's message its work comes from, so that whoever receives the work reads the owner's own words. New work copied it: from its parent, or else from the record the assigning turn was for. Nobody was asked.

An agent's turn often gives work that the turn's record is not about, and a parent often gathers work from several messages. In a check of 123 handed records, 22 showed words of the owner's that did not ask for the work. In 9 of them the first hand-over was already wrong, and in 13 a right origin went wrong further down. By steps from the owner's record, 4 of 72, 5 of 29, and 13 of 22 were wrong: each copy can only keep an error or add one. A receiver cannot tell wrong words from right ones, so it works toward another purpose, which is what ADR-0882 was to prevent.

## Decision

**The agent that gives new work names the owner's message it comes from.** `lervo work assign --title` and `lervo workspace start --started-by` need `--from <message-id>|none`. Nothing copies an origin from a parent, a reviewed record, or the turn's record.

- Without `--from`, nothing is given, and the refusal (`work_origin_needed`) lists the messages near the work, with their words, so the second try can name one.
- A named message must be one Lervo knows: the owner has a record of it, a record near the work comes from it, or it is among the kept messages. Otherwise the refusal is `work_origin_unknown`, or `work_origin_unread` when the kept messages did not all read.
- `none` leaves the record without an origin.
- The same request from another message is refused with `work_open_other_origin`, so a retry never passes on a record that shows other words.

**An unknown origin is said, and words name their records.** A call shows the called record and the results that came back, which can come from different messages. Each block of the owner's words names its records by number. Records an agent gave without an origin, the called one or a result, are named with `owner_words_origin_unknown`, and the receiver is told to take no other message for them. It showed nothing before, which read as if there were nothing to know.

No event, field, or schema is new: a record without an origin was always valid.

## Alternatives

- **Copy the origin, and let a model check it.** A model's check of narrowed hand-overs, tried on the same 123 records, found none of 7 cases and stopped 7 of 111 good ones. It would also leave the wrong value in place whenever it did not answer.
- **Copy the origin only from the parent, or only one step.** 9 of the 22 were wrong at the first step.
- **Take the message when only one is near.** One candidate is not evidence that the work comes from it. This is the same guess as before.

## Consequences

- Giving work takes one more argument. An agent whose session started with the older guide is refused once and tries again.
- The origin is what the giver states. Lervo checks that the message exists, not that its words ask for the work, so a wrong choice is still possible.
- Records given before this change keep their origins, some of them wrong. Nothing in a record tells which, so none is changed.
- The guide says to use `none` when unsure. If most work is given with `none`, receivers lose the owner's words, so the share of `none` is counted with the wrong ones.

## Cost

No model call and no hook work. A command with `--from` reads the owner's record and the records near the work by key, never the whole ledger, and the kept messages only when those do not name the message. A refusal reads the kept messages, at most 256.

## Verification

- `packages/repository-knowledge/test/work-record-origin.test.ts`: a named origin stays through a hand-over; none is copied from a parent, a reviewed record, or one the work waits for; the same work under another message is refused.
- `apps/cli/test/work-named-origin.test.ts`: each refusal and what it lists, each way a message is known, and `none`.
- `apps/cli/test/workspace-start-work.test.ts` and `workspace-start-command.test.ts`: the same for a started conversation, before anything is made.
- `apps/cli/test/work-origin-words.test.ts` and `work-room.test.ts`: the unknown line and the words name their own records, both when the called record has no origin and when a result has none.
- Installed: work given after the release that holds this change is checked by the same criteria as the 123 records, giving the wrong, the unknown, and the total. Until then the effect is unknown.
