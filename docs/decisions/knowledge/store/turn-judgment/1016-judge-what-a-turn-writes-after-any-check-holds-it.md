# ADR-1016: Judge what a turn writes after any check holds it

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("The second `Stop`")
Related: [ADR-0757](0757-refuse-to-write-over-a-turn-judgment-record-that-cannot-be-read.md), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-0907](0907-give-a-judgment-whose-answer-is-out-its-own-time.md)

## Context

A turn can be held once at its first `Stop`, by the turn judgment or by another check, such as the one that asks for a named next step. The turn then writes again and ends at a second `Stop`. ADR-0738 has that `Stop` judge what was written after the first.

It did so only for turns the judgment itself had held. The first `Stop` records a turn under its open-turn marker's key and closes the marker, so the second names the same turn by its prompt and finds no entry under that key. It then took the session's newest entry, and only when that entry was marked `held`. A turn held by another check has no such mark: its later words were judged by nothing, and nothing said so.

Counted from the installed record and transcripts of 2026-12-26 UTC up to about 21:30 (the releases installed that day, the last of them CLI 0.106.4):

| Repository | Messages written after a hold and in no judgment | In turns | Messages judged |
| ---------- | ------------------------------------------------ | -------- | --------------- |
| lervo      | 94                                               | 69       | 4,899           |
| axli       | 419                                              | 89       | 4,644           |

On the same day no turn whose transcript was still changing was held more than once (74 turns in lervo, 93 in axli), so there is no third stretch to judge.

## Decision

1. **The position of the prompt names the entry.** A second `Stop` named by its prompt takes the session's latest entry on the same transcript that was read past that prompt. Only the turn's own first `Stop` can have read past it, whatever held the turn, so `held` is not asked.
2. **An entry that ends before the prompt is an earlier turn's.** When no entry reaches past the prompt and the newest one has a position, the turn was never recorded, and the second `Stop` judges it whole, without holding it. An earlier held turn is no longer taken for this one.
3. **What cannot be placed is noted.** When the newest entry has no position, or the provider shows no prompt, only an entry the judgment held is taken, as before. Otherwise the `Stop` writes the note `lervo knowledge rules violations` counts as unrecorded, instead of ending silently.
4. **The second `Stop` marks its stretch before its calls.** It writes the entry's `afterHold` as `pending`, with the stretch and its own time, and only that `Stop` replaces the mark with a result. Another `Stop` that finds an `afterHold` makes no call. A mark left for 120 seconds reads as `unchecked` (`hook_ended`), as an abandoned entry does, and the resident judges the stretch again. The result never holds the turn again, and what it confirms goes back at the session's next tool call (ADR-0854).
5. **Later words left unjudged are said, whatever held the turn.** `rule_compliance_unchecked` and `lervo knowledge rules violations` count the turns the judgment did not hold whose `afterHold` is `unchecked`, apart from the corrections of the turns it held, and name each with its reason.

## Consequences

- About one more judge call for each turn another check holds: 69 on the 326 turns counted in lervo, plus a check for each violation found. A served second `Stop` answers before that call runs (ADR-0850), so the turn does not wait for it.
- One more write of the record for each second `Stop` that judges, under the same lock and time limit as the others. A `Stop` that cannot write its mark still judges, so a lock that is not free costs the mark and not the judgment.
- Violation counts rise because words are read that were not read before. A count from before this change is not comparable with one after it unless `after_hold` violations are left out.
- A provider whose transcript shows no prompt keeps the narrower path. No such session was on the record on 2026-12-26: all 5,651 kept entries are of one provider that shows it.

## Alternatives considered

- **Keep the marker open until the second `Stop`.** A first `Stop` cannot know whether another check will hold the turn, and an open marker would let the next prompt judge the turn's words again.
- **Take the newest entry without asking for `held`.** It names an earlier turn whenever the turn's own first `Stop` recorded nothing, and its words would then count against that turn.
- **Mark the entry when another check holds.** That ties the judgment to every present and later check at the end of a turn. The position is already recorded.

## Verification

- The entry is chosen in `apps/cli/src/turn-judgment-first-entry.ts`.
- `apps/cli/test/turn-judgment-other-holds.test.ts`: a turn another check held, a later `Stop`, a turn never recorded behind an earlier held one, an entry of another transcript or session, an entry without a position, the latest of two entries past the prompt, a `Stop` that ends during its calls, and three `Stop`s at once.
- `apps/cli/test/turn-judgment-attention.test.ts`: later words left unjudged are counted and named, apart from corrections.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-judgments.test.ts`: only the `Stop` that wrote a mark replaces it, and an abandoned mark reads as `unchecked`.
- Not yet measured: the installed count of messages after a hold that are in no judgment, and the calls added. Both are counted on one installed day after release.
