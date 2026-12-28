# ADR-0882: Carry the owner's words with handed work

Status: `accepted`
Decision date: 2026-12-22
Amends: [work records](../../../specifications/knowledge/work-records.md) ("The owner's words a call carries"), [instruction capture runtime](../../../specifications/knowledge/instruction-capture/runtime.md) (`owner-turns`), [event envelope compatibility](../../../specifications/execution/events-and-privacy/event-envelope-compatibility.md) (schema 30), [ADR-0467](../../knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (the owner's words also rest in `owner-turns`, for seven days)
Amended by: [ADR-0993](owner-words/0993-name-the-owners-message-when-giving-work.md) (new work names its message; no origin is said to be unknown), [ADR-1072](owner-words/1072-tell-a-running-turn-a-long-call-in-a-shorter-form.md) (a running turn may be shown a call without the words, and the words of one message once)
Related: [ADR-0700](0700-call-agents-only-when-work-changes.md), pli_0ebaa290d75be299cc1387d2, pli_8a8d77a186051189d5b4e00e, pli_fa274b1acd68b95338bd29a9

## Context

A call (`workCallText` in `apps/cli/src/work-call-text.ts`) says who sent the work, the requester's words, the record's title, and when it is finished. It never said what the owner wrote. The first agent has the owner's words in its own conversation, but each later hand-over carries only what the handing agent chose to write in a title of at most 240 characters. The owner's purpose was lost on the way: an example the owner gave became the task, and a count named in a check became the goal (pli_0ebaa290).

The owner's numbered messages are already kept, privately, in `owner-turns` (192 KiB a turn, the newest 256, seven days, 0600). Events carry no message text, and nothing linked a record to the message its work came from.

## Decision

### A record names the owner's message its work comes from

A work record has an optional `origin`: the item ID of an owner's message (`pli_<24 hex>` for `msg_<24 hex>`).

- The record of an owner's message names itself, and the newest message when another one joins it.
- New work takes the message its giver names. Until [ADR-0993](owner-words/0993-name-the-owners-message-when-giving-work.md) it took its parent's origin, or that of the record the assigning turn was for.
- Every later move keeps the origin: hand-over, return, and results.

### A store writes the origin from event schema 30

Work records stay schema 22 events, but every move writes its whole record again, and a release that reads 29 or less validates that record against a schema without `origin`. Such a release, still running during an upgrade, could then move no record that has one. So event schema 30 (`workOriginEventSchemaVersion`) gates the writers:

- A store whose writer is below 30 writes each record without its origin, as a store below 24 writes Lervo's changes as the owner's (ADR-0726).
- Once `lervo upgrade --apply` selects 30, a release that does not read it refuses the store with `event_writer_schema_newer` instead of failing on a record.
- Work moved before the store writes 30 has no origin and shows nothing of the owner's words.

### A call shows the owner's words, read from the private store

For the record and each result it shows, a call names the distinct origins, the called record's first, at most three (`MAXIMUM_ORIGINS_SHOWN`), and says how many more it leaves out. For each one it reads the kept message by its number, then what the owner wrote before it to the same agent, newest first:

- Each message is at most 2,000 characters (`MAXIMUM_OWNER_WORDS_PER_TURN`), and all of them at most 8,000 (`MAXIMUM_OWNER_WORDS_TOTAL`). Each cut says how many characters it left out and falls between characters, never inside a surrogate pair such as an emoji, since a half pair makes the core link refuse the line.
- The block says how many kept turns it did not show: beyond the bound, kept files that did not read, and turns kept before this change that name no agent.
- The words come before the results, so an agent reads the purpose before it reads what came back.

A short message such as "go on" no longer stands for the purpose alone: the earlier words to the same agent come with it.

### Only the owner's own words are kept and shown

`owner-turns` keeps only messages the app numbered as the owner's, so Lervo's notices and other agents' messages are never among them. A kept turn now records `addressedAgentId`, the agent of the session the owner wrote to, as the capture queue already knew it.

### What cannot be shown is said, with its code

A call says one of these codes first, then "Lervo could not show the owner's words behind" the records it names, with the message number:

- `owner_words_not_kept`: no kept turn has the number, as after seven days or beyond the newest 256;
- `owner_words_unreadable`: the store did not list or the turn did not read;
- `owner_words_unread`: the process that made the call has no reader of the owner's words.

A record an agent gave with no origin says `owner_words_origin_unknown` ([ADR-0993](owner-words/0993-name-the-owners-message-when-giving-work.md)). A record of the owner's or of Lervo's shows nothing.

### Another reader takes the same store

`ownerWordsTo(root, { agentId, through, now })` in `@lervo/repository-knowledge-runtime` gives what the owner wrote to an agent at or before a time, newest first, within the same bounds. It throws when the store cannot be listed, so a failure is never an empty list (pli_8a8d77a1).

## Privacy

The `plan.work.changed` event carries `origin` with the other record fields: an item ID, never the words. The words stay in `owner-turns`, which is Git-ignored and 0600, and are read only when a call is made. The resident core keeps what it read in memory, so it does not read it again for each call. The words of a removed or expired file leave that memory at the next reading of the same repository, not when the file goes; until then no call gives them. A call shows them to an agent of the same project, as the owner's message already reached the first agent.

## Cost

No model call. The resident core reads the store when it makes a call, never in a tool hook: per shown origin, the newest kept files until the first one older than seven days, at most 256, and at most three origins per call. The cost grows with the bounded store, not with the history of records.

## Consequences

- Each agent the work reaches reads the owner's words, however many times it was handed on, for seven days after the message.
- Work older than the store's bound says `owner_words_not_kept` instead of the words. Keeping the words longer is a change of the store's bound, not of this decision.
- Turns kept before this change name no agent; a call shows such a message alone and counts the others as kept without an agent.

## Verification

- `packages/repository-knowledge-runtime/test/work-record-store.test.ts`: a store that writes 30 keeps the origin of the owner's record and of the work under it; a store that writes 29 writes both without it.
- `packages/repository-knowledge/test/work-record-origin.test.ts`: the owner's record names its newest message; work keeps the message its giver named through a hand-over, and none is copied from a parent.
- `packages/repository-knowledge-runtime/test/owner-words-to.test.ts`: the reading by agent and time, the bounds, a cut at an emoji under either bound, a file that does not read, a store that does not list, the seven days, and the reading from one message.
- `apps/cli/test/work-origin-words.test.ts`: which origins a call shows, the text, each unknown code, and the reading of a store that holds no message or does not list.
- `apps/cli/test/work-room.test.ts` ("the owner's words a call carries"): a call handed on twice shows the words to each agent and above the result it gives back; a call with no reader says `owner_words_unread`; work that names no message says so.
- Installed: in lervo and axli, work from an owner's message handed on twice shows the receiving agent the owner's words, and the result shows them beside it.
