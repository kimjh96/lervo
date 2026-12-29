# ADR-0945: Count what both paths sent back and what followed

Status: `accepted`
Decision date: 2026-12-24
Amended by: [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md) (`ruleEnded`), [ADR-1118](../../../coordination/work-records/promises/1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (`covered`)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (the attention report), [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (what `owner_rule_violated` says of a language rule), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (The report), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (what a hold records), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (the daily report), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Visible)
Related: [ADR-0764](0764-judge-an-unchecked-correction-again-in-the-resident.md), [ADR-0924](0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md), pli_11d0ff29370e232c9b3f419f

## Context

A broken owner rule goes back to its agent by one of two paths. A first `Stop` keeps the turn open (ADR-0738), or the session's next tool call is denied once (ADR-0854). `owner_rule_violated` counted the first path alone, and the daily report counted neither. A rule whose breaks went back at tool calls showed `sent back 0`.

On the lervo host, for the day ending 2026-12-24T14:08Z, `Stop` holds sent 5 turns back. Tool calls sent 195 breaks back: 114 were followed by words that kept the rule, 8 by words that broke it again, and 73 by no judged words yet. Two more were recorded and not yet delivered. On axli in the same day there was no hold, and 22 breaks went back at tool calls.

Cause: the counts read `held` and `afterHold` of the turn judgments, and neither report read the session records of `.lervo/state/knowledge/send-backs/`.

## Decision

- **One module counts both paths.** `ruleSendBackCounts` in `packages/repository-knowledge-runtime/src/owner-rule-send-back-counts.ts` reads the turn judgments and the send-back records for a period, per agent and rule. The attention report and the daily report both use it.
- **What followed is one of three.** `putRight`: the next judged words kept the rule. `brokenAgain`: they broke it. `notKnown`: no judgment has settled it. The three add up to `sentBack`, and an unsettled one is never put right.
- **An undelivered send-back is not sent back.** Its session made no tool call after it was recorded. It is counted as `undelivered`, outside `sentBack`.
- **A hold says which rules it named.** The write that marks an entry `held` also records `heldFor`: the rules the hold named, each once. An `afterHold` a later hold takes records its own (ADR-0753). `apps/cli/src/turn-judgment-hold.ts` writes both. A held turn counts a hold for those rules alone. It names no language rule (ADR-0770) and no break a send-back carried, and it is empty when the turn was kept open only for an earlier turn's break. The violations report and `rule_compliance_unchecked` name the same rules.
- **An older hold says nothing.** An entry held before this was recorded has no `heldFor`. Its rules are counted apart, as `unnamed` in the daily report and `heldUnnamed` in the attention item, outside `sentBack`, and the total reads `or more`.
- **A break only the line check found is shown apart.** The line check has no independent check. Such a break makes an `owner_rule_violated` item with `count: 0`, whose instruction says that no turn judgment confirmed it. `foundOnlyByLineCheck` counts it.
- **The agent comes from the turn judgments.** A send-back record names no agent. Its turn's entry does, or else the one agent of its transcript. When neither does, no agent's item counts it, and `rule_compliance_unchecked` says how many there are in `sendBacksUnattributed`.
- **What was not read is unknown.** When the records cannot be listed, `atNextCall` is null and the line reads `sent back N or more`. A session record that does not read is counted in `sendBackRecordsUnreadable`. `sendBacksMayBeCut` is true when a session holds its 64 newest and the oldest is from within the period, or when 256 sessions are kept.
- **The daily report has a section.** `sendBacks` holds the day's counts per rule, those of an unknown agent too. A day counts a break by when it was found and a hold by when its turn ended. A report written before this says so, and a failed read names its code.
- **A language rule goes back too.** ADR-0854 already sent its breaks back at a tool call while ADR-0770's words said they were only counted. Its item now carries the counts at a tool call and says that a break never holds a turn.

## Rejected alternatives

- **Writing each send-back into the turn judgment entry.** The line check finds breaks before a turn has an entry, and a second copy of the outcome could differ from the first.
- **Adding the agent to the send-back record.** It would help later records only. On the measured day the turn judgments named the agent of every send-back.
- **Reading the held rules from the send-back records.** An earlier draft counted a hold for each broken rule with no send-back. When a session's record could not be read, a break of unknown outcome then showed as held and put right. The daily report also counted a hold for a language rule, which never holds a turn.
- **One total for both paths alone.** The two paths count different things, so the parts stay visible.

## Consequences

- `sentBack` adds turns held and send-backs recorded. A turn held for one rule with three breaks counts 1. At tool calls, a send-back not yet delivered stands for every earlier break of its rule in the same transcript, so three breaks count from 1 to 3.
- A break such a send-back stands for has no record of its own, so no report counts it as sent back. In the records of 2026-12-22 to 24, 56 of 289 confirmed breaks in turns no hold took had none on lervo, and 8 of 59 on axli.
- The last day's holds made before the release show as `unnamed` until they age out, 5 on lervo on the measured day.
- `putRight` says that the next judged words kept the rule. It does not say that the send-back is why, and a judgment can be wrong (ADR-0924).
- The daily report reads what the records say when it is written, so a break settled later stays `notKnown` in it.
- On the two hosts' records of that day, 16 and 32 session files, reading took 2.8 to 5.5 ms at p95 and counting 2.6 to 4.4 ms. The time with 256 session files was not measured.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-send-back-counts.test.ts`: every state, a hold's three outcomes, the rules a hold named, a hold that names none, the agent, the period's edges, the bounds, and the section.
- `apps/cli/test/turn-judgment-unheld.test.ts` and `apps/cli/test/turn-judgment-send-back.test.ts`: which rules each hold records.
- `packages/repository-knowledge-runtime/test/owner-turn-capture-work-deliveries.test.ts`: the resident's report carries the section.
- `apps/cli/test/owner-rule-send-back-attention.test.ts`: both items, their lines, and the read of real records, unreadable ones included.
- `apps/cli/test/knowledge-rule-send-back-lines.test.ts` and `apps/cli/test/knowledge-rule-enforcement-command.test.ts`: the report's lines and the command.
- **On the host.** After the release, the attention report and one daily report are compared with a count made straight from the session records of the same period.
