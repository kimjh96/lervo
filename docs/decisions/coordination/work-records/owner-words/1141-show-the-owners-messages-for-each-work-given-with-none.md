# ADR-1141: Show the owner's messages for each work given with none

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1057](1057-show-the-owners-messages-before-none-is-taken.md) (where the digits after `none:` come from), [work commands](../../../../specifications/knowledge/work-records/commands.md)
Related: [ADR-0993](0993-name-the-owners-message-when-giving-work.md), pli_62ef8d1cf98041f1f9c19baa, pli_f402514fd9f2be4b1a5a45b2

## Context

ADR-1057 takes `none` only from an agent that was shown the owner's messages near the work. The digits after `none:` came from the listed messages alone, so a value shown for one work was taken for any other work with the same list.

On the installed 0.109.0 to 0.111.5, from 2026-12-28T18:47Z to 2026-12-30T11:07Z, one reviewer read 48 of the 483 records without an origin in two projects. In 11 of them a message of the owner's asked for the work, 9 of the 11 borderline. In 9 the list had held that message. For 5 of those 9, the agent used a value it had been shown more than 20 minutes earlier. Of the 22 blanks whose value and time of showing were found, 8 used one shown 20 to 228 minutes earlier. One session gave 22 works with other titles the same value.

## Decision

**The digits after `none:` also come from the work's title.** A value shown for one work is refused for another with `work_origin_unseen`, the same list, and the value for that work. Lervo still keeps nothing about what it showed. The same work given again, with the same title, keeps its value while the list is the same.

Plain `none` with nothing near the work is taken as before. No event, field, or code is new.

## Alternatives

- **Let a value end after some minutes.** The value would have to carry a time, and an agent that gives several works in one turn would still use one value for all of them.
- **Bind the value to the completion condition and the message text too.** An agent often corrects those between the refusal and the second command, and would be refused for work it was just shown the list for.
- **Refuse a value that a script copied from the refusal.** Lervo cannot tell it from one an agent typed. 3 of the 48 were given that way.

## Consequences

- Each work given with `none` while a message is near takes one refused command. An agent that gives several works in one turn is refused once for each, where it was refused once for all.
- Lervo shows the list for each work. It does not prove that the agent read it. In 3 of the 9 the agent had just been shown the list and still said `none`, so this does not end every blank.
- Whether fewer records stay blank although the owner's words exist is unknown until it is counted on an installed release, by the same criteria.
- An older CLI refuses a value of this one and shows its own, and the other way around.

## Verification

- `apps/cli/test/work-named-origin.test.ts`: a value shown for one work is refused for another with the list, the value that refusal gives is taken, and the same work keeps its value.
