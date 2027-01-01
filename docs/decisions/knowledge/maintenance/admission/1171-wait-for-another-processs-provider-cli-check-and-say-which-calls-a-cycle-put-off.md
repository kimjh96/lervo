# ADR-1171: Wait for another process's provider CLI check, and say which calls a cycle put off

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (what a `busy` outcome carries)
Related: [ADR-1147](../cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md) (the process that holds the lock), [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md), [ADR-1068](../../documents/capture/1068-review-the-rules-in-force-and-end-what-is-over.md) (the review of the rules in force), pli_f35d049c1aa4249add92a2a6

## Context

One process of the host at a time checks which provider CLI may be called, under a kernel lock. A process that found the lock taken failed at once with `knowledge_capacity_unavailable`, and its caller put the call off.

Since ADR-1147 a second process makes such checks all day: the one that judges beside the cycles. A repository's own turn comes once in tens of minutes, and one second of bad luck in it put a call off until the next one. The review of the rules in force ran once in `lervo` and once in `axli` on the first installed day of CLI 0.111.8, and both ended before they asked anything.

**The lock is often taken.** On 2026-12-31 the lock was read 24,605 times in 600 seconds, by asking the kernel who holds it. It was taken in 24% of the reads, 28 times in all, always by the judging process. The median hold was 1.5 seconds and the longest 29.9. The load average was 40 to 65 on 10 processors.

**Nobody could see it.** The reason `knowledge_capacity_unavailable` also stands for a host with no free call slot. And a cycle that gives way to another repository drops the result of its owner-turn work, with the count of the calls that work put off.

## Decision

1. **A caller waits up to 30 seconds for the lock.** `PROVIDER_CLI_RESOLUTION_WAIT_MS` in `packages/repository-knowledge-runtime/src/provider-cli-admission.ts` is the bound. When the lock is still taken then, the call is put off as before. The wait ends as soon as the holder does.
2. **The cycle names the cause.** A call put off for the lock counts under `knowledge_provider_cli_cache_held` in `deferredCalls`. The steps still treat it as missing capacity, because what they do next is the same.
3. **A cycle that gives way keeps the count.** Its outcome carries `ownerTurnsDeferred`, the `deferredCalls` of the owner-turn work whose result it dropped. It is absent when that work put nothing off. The counts hold stages and reasons, no text of a rule, a turn, or a repository.

### Why 30 seconds

The 28 holds were replayed: a call that comes at a random moment of the 600 seconds waits until the hold ends or the bound is reached.

| Bound, seconds | Calls put off | Mean wait of a call, seconds |
| -------------: | ------------: | ---------------------------: |
|              0 |         23.5% |                            0 |
|              5 |         11.5% |                         0.80 |
|             10 |          6.7% |                         1.25 |
|             20 |          2.2% |                         1.66 |
|             30 |            0% |                         1.75 |

A turn may hold its slot for 20 minutes, so a wait of 30 seconds at most does not change who gives way.

## Alternatives

- **Take no lock for a check that finds nothing new.** Two processes that both find something new would then pay for the same probe twice.
- **Shorten the holds.** What makes a hold last 10 to 30 seconds was not examined. A shorter hold would lower the share, and a call that comes during one would still be lost.
- **A reason of its own for the steps.** Each step would need the same answer for two reasons.

## Consequences

- A turn can be up to 30 seconds longer for each call that meets a hold. An upgrade that waits for the turn waits as long.
- No hook waits here. The judgments of a hook ask a provider on a path of their own, and only background work resolves one through this lock.
- A paid probe can hold the lock for longer than 30 seconds. The calls that meet one are put off as before, and are now counted under their own reason.

Limits of what was measured: one sample of 10 minutes under a high load. That the lock is what put off the two reviews is not known, because no line said why; with this change the next one says it. The lines of the judging process still give one reason for both causes.

## Verification

In `packages/repository-knowledge-runtime/test/`:

- `packages/repository-knowledge-runtime/test/provider-cli-cache-lock.test.ts`: a caller goes on when another process lets go within the wait, and fails as held when it does not.
- `provider-cli-admission.test.ts`: a resolution waits for a holder.
- `governed-placement-call.test.ts`: a call put off for the lock is counted under its own reason.
- `owner-turn-capture-work.test.ts` and `worker-boundaries.test.ts`: the counts reach the outcome of a cycle that gives way.

The outcome is judged in the installed product: the review of the rules in force reaches its end, and the calls put off for the lock are counted before and after.
