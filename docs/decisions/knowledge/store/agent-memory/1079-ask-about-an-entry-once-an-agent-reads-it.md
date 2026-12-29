# ADR-1079: Ask about an entry once an agent reads it

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (every entry is checked, dormant ones last; an entry nobody reads now waits)
Amends: [ADR-0951](0951-give-the-check-against-canon-calls-of-its-own-and-ask-first-about-what-reaches-agents.md) (decision 3, dormant entries stay last)
Amends: [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (decisions 1 and 2, only the end of a cycle arms a pass after one that found nothing due)
Amends: [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (a suspicion of a dormant entry goes ahead of the others; it now waits until the entry wakes)
Amended by: [ADR-1092](1092-keep-the-owner-rules-where-the-cache-holds-them-when-a-lesson-is-checked.md) (a new entry that only a session start can give out waits until one gives it; the rules leave the request)
Related: [ADR-0991](0991-let-the-check-against-canon-follow-its-answers.md) (the pace, which stays), [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a changed rule and many entries), [ADR-0461](../../../operations/services/0461-drive-resident-runtime-service-work-from-changes-not-timers.md) (work follows changes), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_517bc675cacc7622ec7bdd84

## Context

The check against canon made 126 calls in lervo and axli together on 2026-12-24, 5,479 on 12-27, and 3,878 on 12-28 up to 14:00Z. The owner wants a call made only where it is needed, with no loss in how well rules and lessons are kept.

**The cause.** ADR-0973 and ADR-0991 let the check go as fast as its answers, and it works through every entry ever written, three calls for each in lervo and four in axli, whether or not an agent still reads it. Read from the stores, the usage events, and the host log on 2026-12-28:

- It is no loop. Of 14,148 calls since 12-25, none repeated the same entry with the same rules.
- Of the awake entries still waiting, 2,267 of 2,632 in lervo and 1,479 of 1,517 in axli had been neither written nor delivered as text for 72 hours.
- About 40 texts a day in lervo and 14 in axli reach an agent for the first time since 12-21 though they are older than a day.
- New entries are read soon: of those written from 12-21 to 12-25, 1,565 of 1,763 in lervo and 297 of 453 in axli reached an agent, half of them within about ten minutes.

One defect did ask again. Whether an entry is dormant was part of the key its verdicts are kept by, so putting an entry to rest, or waking it, dropped every verdict on words that had not changed. It happened to 112 versions since 12-24.

## Decision

1. **Resting changes no verdict.** The key of an entry leaves out `dormant`, as it leaves out the hold and the time: only Lervo writes them. An entry that never rested keeps the key it had, so nothing is asked again for this change.
2. **A dormant entry is asked nothing until it wakes.** It is delivered to no one before that. A suspicion of it is kept and asked about then. A hold whose rule is gone is still released, which takes no call.
3. **An entry no call asked about yet waits once nobody has read it for three days.** The time counts from when it was written or its text last reached a session, whichever is later. When its text reaches a session, by delivery, by `recall`, or by `show <subject>`, it is due. A subject line does not count, nor does the list `show` gives without a subject, whose `--json` form carries every text at once.
4. **What does not wait.** An entry judged against some rules goes on, since a changed rule is asked about many of them in one call. So does a held entry: it is never delivered, so waiting would hold it for good.
5. **A change in the store arms a pass.** Every commit to the knowledge store wakes the resident, which looks after one minute, once for however many commits came, and after the pass in progress for one that came during it. Without this, once the backlog is gone, a new lesson would wait for the end of the next cycle, 30 to 34 minutes at the median on 12-28.
6. **The wait is visible.** The `memoryCheck` line counts the entries that wait as `waiting`, apart from `due`. Such an entry keeps its mark, `not_checked_yet`, wherever it is shown.

The question, the split of the rules, the model, the order, and the pace stay as they are.

`packages/repository-knowledge-runtime/src/agent-memory-canon-due.ts` decides who waits, `packages/repository-knowledge-runtime/src/resident-memory-canon.ts` when a pass runs, `packages/repository-knowledge-runtime/src/resident-passes.ts` what a change arms, and `packages/project-storage/src/event-wakeup.ts` the wake.

## What it is expected to do

The check as it was and as it is now ran over the same copy of the state and the same stores of 2026-12-28T14:10Z, with every question answered `consistent` and no provider called. It counts what is left to ask now, not a day.

| Left to ask                    | lervo | axli  |
| ------------------------------ | ----- | ----- |
| Calls, as it was               | 8,302 | 6,776 |
| Calls, as it is now            | 1,387 | 748   |
| Entries that wait              | 2,302 | 1,507 |
| Questions also asked as it was | 1,387 | 748   |

Every question the new check asked was, byte for byte, one the old check asked too. So what one question finds does not change; what changes is which entries are asked about, and when.

A day after that needs three or four calls for each entry written or changed and for each old one read again. From the counts above that is about 2,100 calls in both projects. It is an estimate; the effect in an installed build is unknown until it is measured.

## Consequences

- **An old entry's first delivery carries the mark, and its check follows minutes later.** Before, it might have been checked by then. In the sample of ADR-0925, 1% of `result` entries in lervo and 5% in axli were held rightly, so a few of the entries that wait break a rule. They are found when an agent reads them, not before.
- A pass costs about 0.1 to 0.2 seconds of processor time with about 4,970 entries in lervo and 3,310 in axli, after a first pass of 1 to 1.4 seconds that also loads the code (six passes each), and runs at most once a minute while agents work and nothing is due. It reads every current entry, so it grows with their number, not with the store's history.
- A read by `show <subject>` is a delivery like one by `recall`, so it also counts toward the 10 sessions after which an entry nobody acknowledged rests ([ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md), decision 4).
- If the record of deliveries is lost, an old entry waits until its text is delivered again.
- A process that writes to the store without pinging, or a channel that cannot start, wakes nothing. The channel records its fault, and the end of a cycle still arms a pass.
- After a rollback, the older check asks about the waiting entries again, and once more about the dormant ones. No record has to be converted.

## Alternatives

- **Send all rules in one call or two.** Fewer calls, but fewer contradictions found: on the same 83 entries, 14 and 14 as installed, 7, 6, and 6 with one call, 13, 11, and 12 with two (2026-12-27).
- **Slow the pace.** It makes the same calls later, and new lessons wait behind old ones.
- **Key an entry by its kind, subject, and text alone.** It matches what the question sends, but would drop about 4,000 verdicts already given.
- **Let everything wait until it is read.** Half of the new entries that are read are read within ten minutes, so many first deliveries would carry the mark that a prompt check removes.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-reader.test.ts`: a dormant entry before, during, and after its rest, a rule added meanwhile, the three-day edge, a subject line and a text, a judged and a held entry that are old, and the same question before and after the wait.
- `packages/repository-knowledge-runtime/test/resident-memory-canon.test.ts`: a pass a minute after a change, one for many, one after a pass, none beside an armed one, and a commit in a real store before and after the stop.
- On the installed build, one day in lervo and axli apart: calls, entries settled, `waiting`, the time from writing a lesson to its first call, and the time from an old lesson's delivery to its check, against 2026-12-27.
