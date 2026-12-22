# ADR-0873: Look at the work records in parts, so a turn's end waits for one

Status: `proposed`
Decision date: 2026-12-22
Related: [ADR-0700](0700-call-agents-only-when-work-changes.md), [reach](../../../specifications/knowledge/work-records/reach.md), [core link](../../../specifications/execution/product-surfaces/ade-core-link.md), `pli_8dca1c5b`, `pli_d9f2fa68`

## Context

The work link passes everything a session does to the work records in one order, and a look at every repository's records is one step of that order. A turn's end that arrives while a look runs waits for all of it. The end's own step then looked at every repository again before the turn's output was answered, and so did the step that follows the app's request for turns.

The core log of the installed product, from 2026-12-20 10:37Z to 2026-12-22 05:27Z, shows what that cost:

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

- `work-room-look-parts.test.ts`: two parts for each repository; calls decided on the records after what came between parts; one repository owed and tried again; a turn begun after the app's list is not cut off, and one already recorded is; nothing given once the app comes back until a look settles; the `work_turn_end` line, for a failed save too.
- `work-link.test.ts`: an end waits behind one part, one look runs at a time, and a stop holds or comes after a call.
- `work-room-look-cost.test.ts`: both parts' times, and `longest_ms`.

## Follow-up

- On the installed build, count the late ends and the longest wait over one day of use, and compare them with the figures above (`pli_8dca1c5b`). Not measured yet.
