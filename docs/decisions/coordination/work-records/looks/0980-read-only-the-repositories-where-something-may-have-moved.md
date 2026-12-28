# ADR-0980: Read only the repositories where something may have moved

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0873](../0873-look-at-the-work-records-in-parts-so-a-turns-end-waits-for-one.md) (a look has two parts for each repository)
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) ("the only timer": one more, while a skipped repository waits)
Amends: [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (which looks read `exit.json`)
Amends: [ADR-0737](../0737-judge-work-records-by-what-they-wait-for.md) (which looks read `landing`)
Amends: [ADR-0768](../0768-call-the-owners-delegate-on-what-the-owner-holds.md) (which passes read the registry again)
Amended by: [ADR-1049](1049-look-again-when-a-handed-programs-end-was-left-unwritten.md) (a handed program's end left unwritten asks for a look)
Related: [reach](../../../../specifications/knowledge/work-records/reach.md), `pli_420f7c4c`, `pli_af90f987`

## Context

A look read the records of every repository on every change of one. The specification left open whether it should read only the repositories whose records changed, until a day of `work_look` lines could answer.

The lines of 2026-12-25, up to 21:41Z on CLI 0.105.20 and 0.106.0, answer it:

- 5,709 looks, each over eight repositories, took 834 ms at p50, 4,648 ms at p95, and 8,360 seconds together. 578 of them (10%) gave out a call.
- Four of the eight repositories had 30 work events or fewer on the whole day. `digimon` had 30, and three had none.

Whether a repository's records changed is not enough to decide. A look also asks about what the records do not say: whether an agent's session is still busy, whether the default branch holds a commit, whether a runner still lives, and who the owner's delegate is. At each of 24 hourly points of that day, the other four repositories waited for at least one of these. A rule that lets a repository rest only when it waits for nothing outside its records would let those four, which hold nearly all the work, never rest.

## Decision

1. A repository that a look read rests: later looks do not read it, and it has no parts. Its rest ends when one of these comes:
   - Its work events moved. The number is taken before the read, so a change that comes with the read ends the rest too.
   - A time its records name came, such as the deadline of a wait.
   - It waits for something outside its records, and this look asks about that.
2. A look asks about what is outside the records in two cases. One is that anything but the records asked for it, such as a turn that ended or an app that came back. The other is that 30 seconds passed since a look last asked. `OUTSIDE_KNOWN_MS` in `apps/cli/src/work-room-resting.ts` holds the number.
3. It asks for all repositories at the same look. A look that skips such a repository answers when it is asked again, and the one timer waits for that. The look that asks leaves no time of its own, so when nothing else changes, nothing looks again.
4. What is not known never counts as unchanged. A repository does not rest when its store is not watched, its work events do not read, its records do not read, its cut-off turns are not settled, or a turn of it waits for the computer's memory ([ADR-0984](../../../execution/providers/resource-limits/0984-start-no-turn-while-the-computer-is-critically-short-of-memory.md)). A wait that could not be ended, or a runner that could not be stopped, is asked about again as in decision 2.
   - A look that could not read something leaves a time to look again, 30 seconds later: the list of repositories, a repository's records, cut-off turns it could not settle, or a part that failed. Nothing else may ask for a look after it. What does not read for long is tried every 30 seconds, and each try is logged.
   - A look that could not list the repositories asked nothing, so the next look asks about what is outside the records, whatever asked for it.
   - A wait whose end could not be written leaves no time of its own. The next look that asks tries it again. [ADR-1049](1049-look-again-when-a-handed-programs-end-was-left-unwritten.md) changes this for a run wait: its end asks for a look.
5. `work_look` gains `resting`, the number of repositories a look did not read because they rested.

### Why 30 seconds

Nothing says when a branch moves, a runner dies, or the delegate changes, so this is how late such a change may be seen while records keep changing. Replayed over the looks and turn ends of 2026-12-25, the 45,672 repository reads become:

| Asked again after | Repository reads | Share of today's |
| ----------------- | ---------------: | ---------------: |
| 10 seconds        |           12,022 |              26% |
| 30 seconds        |            9,290 |              20% |
| 60 seconds        |            7,804 |              17% |

Most of the saving is there at 30 seconds, and doubling the delay removes only 3 more points. The replay counts the four busy repositories as waiting all day, and takes the first look after each logged turn end as one that asks. It does not count other causes, such as an owner's message, so the installed number can be higher. It says nothing about time.

## Rejected alternatives

- **Let a repository rest only when it waits for nothing outside its records.** Simple, and it would leave the four busy repositories read by every look.
- **A time of its own for each repository.** Each look that skips one would arm the timer for it, and with several repositories one would always be due next. Looks would then run on a cadence with nothing changing.
- **Read only the repository whose event store woke the look.** A look that moved behind other steps covers several changes, and a wake that fails would lose its repository. Where the events stand is read when the look begins, so nothing has to be handed over.
- **End the rest of only the repository whose session had something happen.** An agent's sessions can hold calls of other repositories, and several of these causes name no repository. Narrowing them is left until the installed lines show that they cost.

## Consequences

- A look reads the repositories that changed, and those that wait for something outside at most every 30 seconds or when the sessions had something happen.
- A commit that lands with no change of a record can be seen up to 30 seconds later than before while other records change. While nothing changed, no look ran before this decision, and now one look follows within 30 seconds of the last one that skipped a waiting repository.
- What each repository was left with is kept in memory. A core that starts reads every repository once.

## Verification

- `work-room-resting.test.ts`: when a repository rests, one row for each thing outside the records, the 30 seconds and not before, one asking for all repositories, a clock that moved backward, and records whose place is not known.
- `work-room-look-parts.test.ts`: a look reads only the repository that changed, a change during the read, the time it answers and that it arms no further one, a call given out at once after a turn's end, and a repository that did not read, was not written, or is owed. It checks the time that each look that could not read something leaves, and that the look after a failed list asks what that one was for.
- `work-link.test.ts`: which looks are for the records and which for anything else, also when both ask for one look.
- `work-records-wake.test.ts`: work events move the number and other events do not, also for one that comes between the two reads.
- `work-link-resident-heads.test.ts`: with the real registry, store, and watch, a repository rests at the resident link's next look, and a stopped watch leaves no head.

Not measured yet in the installed product. After a release with this decision, one UTC day of `work_look` lines is compared with the days before it (`pli_420f7c4c`).
