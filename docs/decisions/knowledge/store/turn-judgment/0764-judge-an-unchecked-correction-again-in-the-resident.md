# ADR-0764: Judge an unchecked correction again in the knowledge resident

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md) (one cycle judges every due turn and correction), [ADR-0798](0798-judge-every-rule-a-turn-applies-to-with-the-context-it-was-given.md) (the rules of a turn that recorded none)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("The second `Stop`"), [ADR-0745](0745-judge-unchecked-turns-while-turns-run.md) (what the resident judges), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (the entries a hold named), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (the record, Sent back once, Unfinished), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md) (`correctionsUnchecked`)

## Context

When a turn is held for a confirmed violation, its second `Stop` judges what the turn wrote after the hold and records the result as `afterHold`, on the held turn's entry and on each earlier entry the hold named. That judgment runs inside the second `Stop`'s handler limit. When it times out, or a check does not finish, the `afterHold` is `unchecked`. ADR-0745 has the knowledge resident judge an `unchecked` turn again in a later cycle, but nothing judges an `unchecked` `afterHold` again: the second `Stop` recorded neither the stretch it read nor when it ran, so no later judgment could read the same words.

On 2026-12-07 the product owner opened pli_936081fd: results the judge left unchecked must be judged later, never left (owner rule `rule_71ba2fb394f82b0827829cd2`). The host's record at 2026-12-07T19:02 UTC held 993 entries from 2026-12-06T13:43 on. 107 were held. 76 of those had an `afterHold`: 68 `judged`, and 8 `unchecked` (4 `timeout`, 4 `check_unfinished`), the newest at 18:24 and 14:42 under v0.93.0. One earlier entry a hold named carried an `unchecked` `afterHold` as well. Operating attention counted these as held turns whose correction no judgment reached.

The cause: the second `Stop` was the only judge of a correction, and it kept nothing a later judge needs, so a correction it left `unchecked` stayed unchecked.

## Decision

### The second Stop records what it read

- On the held turn's own `afterHold`, the second `Stop` records `transcript` (the path, `start` at the end of the first `Stop`'s range, and `end` where its own read stopped) and `at`, the time it ran. It records both whenever it found where the transcript ends: also when the judgment did not finish, when too little time was left to start it (`budget`), and when the rules could not be read (`rules_unreadable`). A held turn whose first `Stop` read no transcript, or whose transcript's end cannot be read, records neither and stays `transcript_unreadable`.
- On each `afterHold` it writes onto an earlier entry the hold named, it records `by`, the holding turn's key. That `afterHold` records no stretch: it is judged with its holder's.

### The resident judges it again

- **Which.** A held turn's own `afterHold` that is `unchecked` and records `transcript` and `at`. The resident takes it in its entry's place in the record's order, oldest first, as it takes an unchecked turn. Within one entry it judges the turn's own `unchecked` judgment first and its correction after.
- **Against which rules.** The turn's recorded rules, or, when it recorded none, every rule for every action, whatever points its enforcement profile names, as at `Stop` ([ADR-0798](0798-judge-every-rule-a-turn-applies-to-with-the-context-it-was-given.md)), and every rule the hold named: the violations of each entry it marked `heldBy`, and those of each `afterHold` it marked. The turn is judged for promises as ADR-0747 says, also when only the hold named the promise requirement, against the records open at the second `Stop`'s `at`.
- **What it writes.** The held turn's `afterHold` takes the judgment. Each `afterHold` that names it with `by` and is still `unchecked` takes the violations of only the rules its entry broke. As when a turn is judged again, a violation an earlier judgment confirmed stays, a new one is added once for each rule and message or action, and the stretch, `heldBy`, and `by` stay. All of these entries are written in one write, and only while the record holds each exactly as the resident read it; otherwise none is written and a later cycle reads them again. So no entry reads as put right while another the same words speak for stays unchecked.
- **Bounds.** As for a turn: a call the host held back costs nothing; a judgment that ran and did not finish spends one of two resident attempts, counted as `afterHold.residentAttempts`; at most three judgment calls, counted as `afterHold.residentJudgeCalls`. A correction past either bound stays `unchecked` and visible. It never holds a turn: ADR-0753 holds a violation its `afterHold` carries at the session's next first `Stop`, as for any other.

### Why the resident, and not the session's next Stop

A held correction is often left `unchecked` because the second `Stop` ran out of time, and the session's next `Stop` has the same handler limit and its own turn to judge first. The resident has no handler limit, already admits these calls one at a time while turns run (ADR-0745), and already bounds what it spends per turn.

## Consequences

- An `unchecked` correction recorded after this change is judged again within the resident's bounds, so a held violation reads as put right or not instead of staying unchecked.
- The 9 `unchecked` corrections recorded before this change record no stretch and are not judged again; they stay visible as corrections no judgment reached until the record's 7 days drop them.
- A held turn with no `afterHold`, because its second `Stop` never ran or never recorded, is unchanged: nothing recorded what it wrote after the hold. It stays visible as a correction no judgment reached.
- The resident's one judgment per cycle is shared by turns and corrections. [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md) lets one cycle judge every due turn and correction in turn.
