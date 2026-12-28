# ADR-0873: Look at the work records in parts, so a turn's end waits for one

Status: `accepted`
Decision date: 2026-12-22
Amended by: [ADR-0980](looks/0980-read-only-the-repositories-where-something-may-have-moved.md) (a repository that rests has no parts)
Amended by: [ADR-0984](../../execution/providers/resource-limits/0984-start-no-turn-while-the-computer-is-critically-short-of-memory.md) (an unreadable repository can hold others for 15 seconds at most while a turn waits for memory)
Related: [ADR-0700](0700-call-agents-only-when-work-changes.md), [reach](../../../specifications/knowledge/work-records/reach.md), [core link](../../../specifications/execution/product-surfaces/ade-core-link.md), `pli_8dca1c5b`, `pli_d9f2fa68`

## Context

The work link passes everything a session does to the work records in one order, and a look at every repository's records is one step of that order. A turn's end that arrives while a look runs waits for all of it. The end's own step then looked at every repository again before the turn's output was answered, and so did the step that follows the app's request for turns.

The core log of the installed product, from 2026-12-20 10:37Z to 2026-12-22 05:27Z, shows the cost:

- 91 turn ends passed the answer's 10-second bound, the longest at 34,860 ms. 64 of them had steps ahead, most often one look (19) or two (9).
- The other 27 had nothing ahead. Each one's own look took 0.9 to 15.0 seconds, and the end settled within 17 ms of it. Judging and saving took the 2.8 to 15.1 seconds before that look, and no line said on what.
- Over 12,025 looks, one took 558 ms at p50, 2,799 ms at p95, and 26,283 ms at most.

## Decision

1. A look runs in parts, two for each repository: first the waits that ended, then the calls that may go out. Each part is its own step at the end of the order, so what arrived meanwhile comes before the next one. A part reads its repository's records when it begins.
2. One look runs at a time. A look asked for meanwhile waits until it is over, and changes said before that look begins ask for no other. A part that has not begun when its place comes, with steps queued behind it, moves behind them once only, as a whole look did (`pli_fac0310c`).
3. A turn's end only judges and saves the end. While an app asks for the turns, the end then asks for a look, which gives out the calls. Before an app asks, calls can only ride the answer, so the step looks at every repository itself.
4. The step that takes the app's request for turns looks at nothing. It names the sessions that run, and the next look settles each repository's cut-off turns in that repository's own parts. A turn that begins, or whose call is first recorded as written, after the app named its sessions was not cut off.
5. A call is still decided and given out in one step, so an owner's stop comes wholly before it, and holds it, or wholly after it.
6. The core logs `work_turn_end` for each part of an end it saves, with the time of each step, and `work_look` gains `longest_ms`, the time of the look's longest part.
7. A step of the order reads what its own records need, never everything the host has kept.
   - Keeping a turn's words touches the files of that turn's records; the core removes words older than 30 days once, when it starts.
   - Settling a repository's cut-off turns reads each session once, and none when no record is given out.

## Rejected alternatives

- **Look outside the order.** An end would wait for no look. A stop could then be saved between a call's decision and its hand-out, which Bora found on #1740, and a look could give an agent a call before its last end was judged (`pli_3c0801e7`).
- **One order for each repository.** One conversation's session, its agent's other conversations, and the owner's messages meet across repositories, and the app has one list of turns. The parts keep the one order and bound what an end waits for.
- **One part for each repository.** Over the same looks, the calls and the steps before them each reached 11 seconds at most. Splitting them keeps the two out of one part, for a second read of the records, which took 45 ms at p50 for a whole look.
- **Raise the answer's bound.** The end would still wait, and nothing would say so.

## Consequences

- An end waits for one part of a look at most, plus the ends, messages, and reports ahead of it and its own judging. A single slow part still holds it, and `longest_ms` says for how long.
- The step that takes the app's request for turns still reads the owner's messages that were left in order.
- A look reads each repository's records twice.
- The calls an end sets off go out a step later than the end. An owner's stop pressed in between now holds them, where before they had gone out.
- One repository whose records cannot be read holds its own calls only.
- The time to load the ended turn's conversation is not in `work_turn_end`. It shows only as the difference from `work_turn_late_settled`.

## Verification

- `work-room-look-parts.test.ts`:
  - two parts for each repository;
  - calls decided on the records after what came between parts;
  - one repository owed and tried again;
  - a turn begun after the app's list is not cut off, and one already recorded is;
  - nothing given once the app comes back until a look settles;
  - the `work_turn_end` line, for a failed save too;
  - each session read once for a repository, and none when no record is given out.
- `work-words-store.test.ts`: keeping words leaves an old file of other work alone, and the start's removal takes old files only, leaves one written again between its two looks, counts them, and fails when the folder cannot be read.
- `work-link.test.ts`: an end waits behind one part, one look runs at a time, and a stop holds or comes after a call.
- `work-room-look-cost.test.ts`: both parts' times, and `longest_ms`.

## Follow-up

- **Late ends after decision 7.** After a release with decision 7, count the late ends and the longest wait over one day of use, and compare them with the first installed day below (`pli_8dca1c5b`).
  - Measured from 2026-12-23 18:57Z to 2026-12-24 23:03Z, 28.1 hours that include a night when a usage limit stopped most agents: 2 of 579 ends passed 10 seconds, the longest at 17.8 seconds.
  - One waited behind the look of a core that had just started on a new release and folded the work ledger itself ([ADR-0950](../../distribution/host-follower/0950-keep-ledger-folds-before-a-release-runs.md)).
  - The other spent 16.2 seconds in its own `landed` step; which Git call took them is unknown.
- **Requests for turns at a core start.** Five of the 25 late ends below had the app's request for turns ahead of them, which took 10.1 to 36.0 seconds. In all five the core had just started.
  - The request, `lookAtLeft` in `apps/cli/src/work-link.ts`, waited in the work room's queue for the start's work, which upgraded every repository and read its old records before anything else. That work took 3.2 to 33.2 seconds of each wait, and most of the rest was the steps of other turn ends (`pli_4f552d28`).
  - A start now waits only for repositories whose old records never moved ([work records](../../../specifications/knowledge/work-records.md)). Not measured yet in the installed product.
- **Second installed day.** From 2026-12-25 08:49Z to 2026-12-26 08:49Z, on 0.105.20 to 0.106.2, 4 of 1,041 turn ends passed 10 seconds, the longest at 38.5 seconds. All four waited behind a look.
  - For the one at 04:46Z the cause is that the knowledge convergence read the whole repository for 44.6 seconds inside the store's write lock, so the look's own write waited; that capture now runs before the lock ([ADR-0566](../../operations/services/0566-fence-every-durable-convergence-write-exactly.md)).
  - No such capture was found at the times of the other three, and their cause is unknown. Two of them fell in minutes with a host load of 45 to 61.
- **Third installed day, in part.** From 2026-12-27 02:06Z, where the log starts, to 19:27Z, on 0.106.5 to 0.106.7, 1 of 588 turn ends passed 10 seconds, at 12.5 seconds.
  - It waited behind a look that spent 14.0 seconds putting the words of its 101 pending calls together. Each call read every kept message of the owner's again, against decision 7. The resident now reads each once ([what a look costs](../../../specifications/knowledge/work-records/reach.md#what-a-look-costs)).
  - A whole day on a release with that change is still to be measured (`pli_8dca1c5b`).

## First installed day

From 2026-12-22 14:36Z to 2026-12-23 14:17Z, on 0.105.3 and later, 25 of 1,123 turn ends passed 10 seconds, the longest at 133.1 seconds. In the same hours of the day, 07:38Z to 14:19Z, 2 of 282 were late before the release and 17 of 346 after it. Other releases and the load of the host changed too, so the counts do not say what this decision did.

`work_turn_end` showed where the ends' own time went. Over 1,157 lines, the time outside the named steps was 74% of all time, and more than half of each of the 12 ends that took over 10 seconds. Two causes were found in the code:

- **Keeping a turn's words looked through every words file.** The host had 7,921.
  - On a copy, keeping one record's words took 1,351 ms at the median before decision 7 and 6 ms after it (12 runs each, host load 37).
  - With other work holding the event loop for 1 ms at a time, two runs before took up to 45.3 seconds, and two after took up to 28 ms.
  - That the installed ends waited for this is inferred: no line timed it. `words_ms` now does.
- **Settling read every session again for every record given out.** Each read parses the host's launch records.
  - On a copy of that file (256 records, about 339 KB) with 16 sessions and 60 made-up records given out, settling took 1,171 ms at the median before and 16 ms after, for 960 and 16 reads (3 runs each, host load 42).
  - With a busy event loop it takes longer; that was not timed.
