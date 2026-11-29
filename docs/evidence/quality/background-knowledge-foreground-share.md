# Background knowledge beside running turns: foreground measurement

As of: 2026-11-29
Task base: `1f9b700c7`
Status: controlled run verified on the Mac; installed working-day measurement pending

## Scope

This records whether a background provider call running beside a turn slows that turn's terminal hooks, the evidence behind point 6 of [ADR-0675](../../decisions/knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md). It measures hook stage totals only. It does not measure provider latency inside a turn or quota contention on the account.

## Method and results

Both measurements ran on the Mac (Apple silicon, macOS 26) on 2026-11-29. A background call was the resident's own invocation: the installed Claude CLI with the no-capability flags, from the filesystem root, given about 37 KB of repository documentation and asked for a short JSON answer. Totals are the `total` stage of `execution.stages.observed`.

**Controlled run.** A scratch clone of this repository at `main` ran the real `lervo terminal hook` for 64 turns, each a `UserPromptSubmit` and its `Stop`. Turns alternated between off, with no background call on the host, and on, where one call ran back to back for the whole turn and started three seconds before it. The first four turns warmed caches and were dropped. In every on turn, both hooks overlapped a running call.

| Hook               | Arm | n   | p50 (ms) | p90 (ms) | Mean (ms) |
| ------------------ | --- | --- | -------- | -------- | --------- |
| `UserPromptSubmit` | off | 30  | 700      | 1,591    | 922       |
| `UserPromptSubmit` | on  | 30  | 621      | 1,029    | 696       |
| `Stop`             | off | 30  | 509      | 773      | 543       |
| `Stop`             | on  | 30  | 455      | 672      | 479       |

The on arm is not slower at the median or at p90. Its slightly lower numbers are within run-to-run noise and do not show a speed-up. The on arm kept a call in flight for the whole turn, which is a heavier load than the share allows: at most one call per 15 minutes.

**Real team turns.** The same calls ran in interleaved five-minute on and off blocks on the team's checkout from 09:10 to 09:35 UTC, 98 calls in total. Team activity fell during the run, and only 2 `Stop` and 3 `UserPromptSubmit` observations overlapped a call (p50 5,407 and 3,854 ms), against 45 and 55 without a call earlier the same hour (p50 1,483 and 1,111 ms). That sample is too small to support a conclusion either way, so ADR-0675 rests on the controlled run. The installed acceptance gate in the [knowledge maintenance roadmap](../../roadmap/knowledge/maintenance-recovery-and-speed.md) measures it again on a full working day.

Limits:

- The scratch clone has no resident, so its hooks ran in process rather than through the context socket. The comparison is between arms of the same path.
- The calls hit the provider's prompt cache and took 5 to 10 seconds, shorter than an uncached background call. The local cost of a call, one CLI process and its stream, is the same either way.
- The experiment spent about 130 cached calls of about 13,000 input tokens each from the owner's account.
