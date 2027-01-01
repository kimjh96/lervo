# ADR-0875: Record each judgment call's tokens and report them beside the agent's

Status: `accepted`
Decision date: 2026-12-22
Amends: [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-0968](0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md), [ADR-1220](../../../operations/storage/file-events/1220-keep-the-log-of-judgment-calls-open-in-the-process-that-serves-hooks.md) (a process that serves hooks keeps the day's file open)
Related: [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0855](../0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md), pli_5420d64679a2700f4fc47f5b, pli_dedbb7c2

## Context

The line check (ADR-0854) asks a provider about an agent's words at tool calls, and the judgment at `Stop` (ADR-0738) asks again at the turn's end. What this costs could not be measured. For the 24 hours from 2026-12-21 03:05Z, a replay of the transcripts of two repositories bounded the calls between 2,797 and 6,895 in 1,259 turns. Their tokens are unknown.

The cause is in `turn-judgment-ask.ts`. The provider adapters report the usage of each call, and the ask kept only the answer. The Claude calls run without session persistence, so the provider keeps no transcript of them either.

The resident's judgments do not have this gap: their usage is recorded as `resource.usage.recorded` with the channel `knowledge_worker`.

## Decision

1. **The ask returns the usage.** It reads the provider's answer together with its usage. A runner that reports none leaves the usage null, which reads as unknown.
2. **Each call is recorded where it is made.** The line check, the turn's first `Stop`, and the `Stop` after a hold wrap their ask. A call writes one line when it starts and one when it ends to `.lervo/state/knowledge/judgment-calls/<UTC day>.jsonl` in the main checkout. A call whose process ended before its answer therefore still counts as a call, with unknown tokens. The record holds no word, path, or rule, and names the session only by its sha256.
3. **Recording never changes a judgment.** The start is written beside the call. A write that fails leaves the answer as it is.
4. **The day report shows the cost beside the agent's own.** For each agent it gives the calls and tokens by source and by turn, and what the agent's hosted sessions spent that day, from their `resource.usage.recorded` events. A line check runs before its turn has a judgment entry, so its call is placed in the turn whose transcript range holds the end of the words it judged.
5. **What is not known is counted as unknown.** These are a call with no end or no reported tokens, a turn whose judgment made a call that nothing recorded, and a session with no usage record. An unreadable part is named with its code. None of them adds a zero.

The calls are kept in a host-private file, not in the event store. They are operating detail of one host, there are thousands a day, and a hook that is about to end must not wait for the store's writer.

## Consequences

- The agent's total includes its sub-agents. No line check runs for a sub-agent, so none of its calls are missing from the line check's count.
- A session's usage counts on the day its event was recorded, which is the day its turn ended. A judgment call counts on the day it started.
- A line-check call whose start could not be written leaves no trace. A turn-end call in the same case shows as a turn whose calls are unknown.
- When the resident judged a turn again, its entry no longer shows whether the turn's own `Stop` had made a call, so such a turn is not counted as unknown.
- A call whose time was over before the provider was asked is recorded as `not_called`, costs nothing, and is left out of the counts.
- A day's file is read whole for its report and is refused past 16 MiB. Files are removed after 8 days.
- The report adds no provider call.
