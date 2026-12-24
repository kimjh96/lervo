# ADR-0945: Count what both paths sent back and what followed

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (the attention report), [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (what `owner_rule_violated` says of a language rule), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (The report), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (the daily report), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Visible)
Related: [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md), [ADR-0764](0764-judge-an-unchecked-correction-again-in-the-resident.md), [ADR-0924](0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md), pli_11d0ff29370e232c9b3f419f

## Context

A broken owner rule goes back to its agent by one of two paths. A first `Stop` keeps the turn open (ADR-0738), or the session's next tool call is denied once (ADR-0854). `owner_rule_violated` counted the first path alone, and the daily report counted neither. A rule whose breaks went back at tool calls showed `sent back 0`.

On the lervo host, for the day ending 2026-12-24T14:08Z, `Stop` holds sent 5 turns back. Tool calls sent 195 breaks back: 114 were followed by words that kept the rule, 8 by words that broke it again, and 73 by no judged words yet. Two more were recorded and not yet delivered. On axli in the same day there was no hold, and 22 breaks went back at tool calls.

Cause: the counts read `held` and `afterHold` of the turn judgments, and neither report read the session records of `.lervo/state/knowledge/send-backs/`.

## Decision

- **One module counts both paths.** `ruleSendBackCounts` in `packages/repository-knowledge-runtime/src/owner-rule-send-back-counts.ts` reads the turn judgments and the send-back records for a period, per agent and rule. The attention report and the daily report both use it.
- **What followed is one of three.** `putRight`: the next judged words kept the rule. `brokenAgain`: they broke it. `notKnown`: no judgment has settled it. The three add up to `sentBack`, and an unsettled one is never put right.
- **An undelivered send-back is not sent back.** Its session made no tool call after it was recorded. It is counted as `undelivered`, outside `sentBack`.
- **A break counts once.** An entry does not say which of its rules held the turn. A held turn therefore counts no hold for a rule when a send-back was recorded on the same turn's words, or when one had carried the break by the time the hold was made.
- **A break only the line check found is shown apart.** The line check has no independent check. Such a break makes an `owner_rule_violated` item with `count: 0`, whose instruction says that no turn judgment confirmed it. `foundOnlyByLineCheck` counts it.
- **The agent comes from the turn judgments.** A send-back record names no agent. Its turn's entry does, or else the one agent of its transcript. When neither does, no agent's item counts it, and `rule_compliance_unchecked` says how many there are in `sendBacksUnattributed`.
- **What was not read is unknown.** When the records cannot be listed, `atNextCall` is null and the line reads `sent back N or more`. A session record that does not read is counted in `sendBackRecordsUnreadable`. `sendBacksMayBeCut` is true when a session holds its 64 newest and the oldest is from within the period, or when 256 sessions are kept.
- **The daily report has a section.** `sendBacks` holds the day's counts per rule, those of an unknown agent too. A day counts a break by when it was found and a hold by when its turn ended. A report written before this says so, and a failed read names its code.
- **A language rule goes back too.** ADR-0854 already sent its breaks back at a tool call while ADR-0770's words said they were only counted. Its item now carries the counts at a tool call and says that a break never holds a turn.

## Rejected alternatives

- **Writing each send-back into the turn judgment entry.** The line check finds breaks before a turn has an entry, and a second copy of the outcome could differ from the first.
- **Adding the agent to the send-back record.** It would help later records only. On the measured day the turn judgments named the agent of every send-back.
- **One total for both paths.** A hold counts a turn and a tool call counts a break, so the parts stay visible.

## Consequences

- `sentBack` adds turns and breaks. A turn held for one rule with three breaks counts 1; the same three sent back at tool calls count 3.
- When a later judgment of a held turn finds another break of the rule that held it and records a send-back, the hold of that rule is not counted. Each such case shows one hold too few.
- `putRight` says that the next judged words kept the rule. It does not say that the send-back is why, and a judgment can be wrong (ADR-0924).
- The daily report reads what the records say when it is written, so a break settled later stays `notKnown` in it.
- On the two hosts' records of that day, 16 and 32 session files, reading took 2.8 to 5.5 ms at p95 and counting 2.6 to 4.4 ms. The time with 256 session files was not measured.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-send-back-counts.test.ts`: every state, a hold's three outcomes, the break counted once, the agent, the period's edges, the bounds, and the section.
- `packages/repository-knowledge-runtime/test/owner-turn-capture-work-deliveries.test.ts`: the resident's report carries the section.
- `apps/cli/test/owner-rule-send-back-attention.test.ts`: both items, their lines, and the read of real records, unreadable ones included.
- `apps/cli/test/knowledge-rule-send-back-lines.test.ts` and `apps/cli/test/knowledge-rule-enforcement-command.test.ts`: the report's lines and the command.
- **On the host.** After the release, the attention report and one daily report are compared with a count made straight from the session records of the same period.
