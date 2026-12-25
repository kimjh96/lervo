# ADR-0753: Hold a violation found after its turn at the session's next Stop

Status: `accepted`
Decision date: 2026-12-07
Amended by: ADR-0764 (an `afterHold` a hold named records its holder as `by`), [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (a break of the conversation language is never taken), [ADR-0796](0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md) (no earlier turn is judged with a `Stop`), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (what the resident confirms goes back at the session's next tool call; the next `Stop` holds it only when no send-back covers it), [ADR-0945](0945-count-what-both-paths-sent-back-and-what-followed.md) (each mark records the rules its hold named), [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md) (a break of an ended rule holds nothing)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("A violation is sent back in the same turn" and "A judgment that could not finish is said, then finished later"), [ADR-0745](0745-judge-unchecked-turns-while-turns-run.md) (what a resident judgment's violation leads to), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (the record, Unfinished, Visible), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md) (`sentBack`)

## Context

ADR-0738 holds a turn once for a violation its first `Stop` confirms, and holds the session's next turn for a violation that `Stop` confirms in one of the two oldest unchecked turns it judges again. Every other judgment only records what it finds: the knowledge resident's judgment of an unchecked turn (ADR-0745), and a second `Stop` that judges its turn again because the first judgment did not finish. On 2026-12-07 the product owner opened pli_6d12ef78: the team's violations were recorded, and many were never sent back.

The host's record at 2026-12-07T08:48 UTC held 596 entries from 2026-12-06T13:43 on. 125 carried a confirmed violation; 87 of them were held and 38 were not. All 38 were `judged`:

- 35 were judged more than 60 seconds after their turn's `Stop`. In 25 of them the session's next turn had already ended before the judgment was recorded, so the next `Stop` had found the entry `unchecked` and could not finish it either, or had found it `pending`; 3 belonged to sessions with no later turn.
- 3 were recorded within 60 seconds of their `Stop`, none by the resident, near or after the 17-second handler limit. They read as a second `Stop`'s judgment again (`hold` false) or a write after the hook ended; the record does not tell which, and this ADR does not depend on it.

A second count of the same record, at 599 entries, found the same gap one step later: 6 entries carried a confirmed violation in what their turn wrote after it was held (`afterHold`) and no hold had named it, because a second `Stop` never holds.

The cause: a violation recorded after its turn's first `Stop` has returned is held by nothing, because only the first `Stop` that judges it holds, and the session's next `Stop` takes only entries still `unchecked`.

## Decision

### The session's next first Stop holds what no hold reached

- **Which entries.** A first `Stop` that holds reads the record once, as now, and takes the session's entries that are not its own, not among the unchecked turns it judges again, and carry a confirmed violation no hold reached. That is an entry's own violations while it is not marked `held`, and the violations of its `afterHold` while no hold took them. An entry a holding turn named (`heldBy`) has none of the second kind: what the holding turn wrote after its hold is counted on the holding turn's own entry. It takes at most the two oldest of those recorded in the last day, so a backlog drains two turns per `Stop` and an entry older than the record's day is left as recorded. These entries are not judged again: their violations are already confirmed.
- **The same write and the same hold.** They join the `Stop`'s one write, written only while the record holds them as read, so an entry another writer changed meanwhile waits for a later `Stop`. Under that write's lock, the hold names their violations with the turn each ended in, gives each broken rule's full text, marks each entry whose own violations it names `held` with the holding turn's key as `heldBy`, marks each `afterHold` it takes with the same key as `afterHold.heldBy`, and is given only when the write succeeded. An entry held for its own violations has its `afterHold`, when it has one, marked too, so one correction speaks for both. The rules their violations broke are read with the turn's rules, as an earlier unchecked turn's are.
- **The second Stop.** It judges what the held turn wrote after the hold against the rules those entries broke, in their turns and after their holds, and records each one's `afterHold` where it has none, exactly as for an earlier turn judged with the first `Stop`. It never holds again. An entry that already had an `afterHold` keeps it, and its correction is read from the holding turn's `afterHold`, which `afterHold.heldBy` names.
- **Held once.** An entry marked `held` is never taken again for its own violations, and an `afterHold` marked `heldBy` is never taken again. A violation an earlier hold already named is not named again.

### Why the next Stop, and not the next prompt

A line at the next prompt is read by the agent but keeps nothing open: the agent can end its turn without acting on it. The `Stop` hold is the only path ADR-0738 gives that keeps a turn open until the agent answers, and the second `Stop` already checks whether the answer put the violation right. So the hold comes at the session's next first `Stop`, which judges after the agent's output of that turn. A session with no later turn holds nothing, and its violation shows as not held yet.

### Visible

`lervo knowledge rules violations` prints a violation of an entry not marked `held` as `not held yet` while it is less than a day old, since each later first `Stop` of the session takes the two oldest such entries until one holds it, and `not held` once it is a day old. A violation written after a hold prints `held at a later turn` once a hold took it, and `not held yet` or `not held` the same way otherwise. Only `not held` counts as a missed hold; the JSON report gives the first kind as `holdAwaited`.

## Consequences

- A violation the resident or a second `Stop` confirms reaches the agent at the session's next `Stop`, with its rule's full text and quote, and its correction is judged.
- A turn's hold can name up to four other turns: two unchecked turns judged again and two whose violations no hold reached.
- A violation a later judgment adds to an already held turn's own violations is not held again, since `held` marks the entry as a whole and the record names the rules of a hold (`heldFor`, ADR-0945), not its violations. What the held turn wrote after its hold is held once, at the session's next `Stop`.
- Entries recorded before this change are held at their session's next `Stop` while they are less than a day old.
