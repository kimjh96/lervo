# ADR-0955: Ask again whether a rule is in force before acting on its break

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) (what an ended rule still causes), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (which breaks a hold names), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (which breaks a call is denied for), [ADR-0945](0945-count-what-both-paths-sent-back-and-what-followed.md) (what the counts tell apart), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md)
Related: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), pli_b4f6ff50dc469106e5cc7f45

## Context

#2334 took the breaks of an ended rule out of the agents' prompts and the attention report. Three other places still acted on them. Each was reproduced with a rule the owner had retired or replaced:

- **The hold at a turn's end.** A judgment takes up to minutes, and an earlier turn's violation waits for the session's next `Stop`. The hold quoted the rule as it was when the words were judged.
- **The denied tool call.** A send-back waits for the session's next tool call, for days when the session rests. The denial quoted the text the record had kept.
- **The third step's weight evidence.** The resident recorded a `knowledge.rule.violation_observed` for each turn and could raise the weight of a rule nothing delivers.

Cause: each place decided from a record that says how the rule stood when its words were judged, and none asked how it stands when Lervo acts.

## Decision

- **The rule's state is read when Lervo acts.** The hold reads it with the rules and again right before it keeps the turn open. The tool call reads it only when a send-back waits. The resident reads it before it records a turn. `ownerRuleStandings` in `apps/cli/src/ended-owner-rules.ts` answers for the first two; the resident holds the store open and asks the rule's profile.
- **An ended rule causes nothing.** A rule the store no longer holds, or holds as retired or superseded, holds no turn, denies no call, and gains no evidence or weight. A rule that replaced it is judged on its own words only.
- **The record keeps what was found.** The turn judgment keeps the violation, and `lervo knowledge rules violations` lists it with `ruleEnded` and says that its rule has ended. The send-back is marked `endedAt`, so it neither waits nor takes one of a denial's three places. The resident's result names the rule once in `notRaised` as `rule_ended`.
- **An ended send-back is its own count.** `ruleEnded` stands beside `undelivered` in both reports, outside `sentBack`. A daily report written before this has no such count, and its line says nothing about it.
- **An unread state is said.** When the rules cannot be read in time, 1 second at a `Stop` and 200 ms at a tool call, the break is still sent back, and its text says that Lervo could not read whether the rule is in force. It is not marked ended.
- **A dormant rule is in force.** Dormancy lowers delivery, not the obligation.

## Rejected alternatives

- **Dropping the breaks when a rule ends.** The writer of a rule would have to change private records of every checkout, and a session writing its record at that moment would bring the break back.
- **Dropping a break whose rule's state is unknown.** A store that is busy for a moment would silently excuse a break of a rule in force.
- **Reading the state at every tool call.** Most calls have nothing to send back, and the read would cost each of them.

## Side effects

The read opens the knowledge store. On a copy of the lervo store (411 MB, load average 23), 39 reads in one process took 14 to 30 ms at the median and 33 to 118 ms at the 95th percentile over three runs. The first read of a process took 170 ms, 218 ms, and 2.8 s, the last with a cold disk cache. A tool call waits at most 200 ms for it, so a first read can end as unknown, and the denial then says so. A call with no waiting send-back reads nothing.

The 200 ms limit is a timer, so it cannot cut a read that blocks the process, as opening the store file does. A read that blocks past delivery's whole budget, 500 ms, ends the delivery: that call runs, the send-back stays undelivered, and a later call delivers it. In a review run with a store that blocked for 1.4 seconds at each open, three calls passed this way and the first call after the store answered fast was denied.

An owner can end a rule between the last read and the answer. That moment stays open.
