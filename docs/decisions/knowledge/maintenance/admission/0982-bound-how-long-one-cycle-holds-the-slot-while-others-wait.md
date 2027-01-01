# ADR-0982: Bound how long one cycle holds the slot while others wait

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (a waiting repository stops convergence only), [ADR-0832](0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md) (long stages yield to an upgrade only)
Amends: [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (a turn gave way only before a repeated stage)
Amends: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md) (where a holder yields to a waiting resident)
Amends: [ADR-0793](../../../execution/verification/0793-run-background-verification-suites-under-a-host-check-slot.md) (what ends a suite's wait for a slot)
Amends: [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (past the bound a rejected answer gets no second call, so its first is spent)
Amended by: [ADR-1028](1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md) (the 10 minutes no longer end a round of convergence stages)
Amended by: [ADR-1053](1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (the turn after one that never reached convergence begins with it)
Amended by: [ADR-1129](1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (a spent share does not stop a turn's first step)
Amended by: [ADR-1179](slot/1179-pass-a-waiter-that-does-not-take-its-turn.md) (an upgrade or a repository that the holder went past counts as waiting, for giving way at once and for the time bounds, only once it asks again)
Amended by: [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (a scope step may start calls after the 20 minutes)
Amended by: [ADR-1171](1171-wait-for-another-processs-provider-cli-check-and-say-which-calls-a-cycle-put-off.md) (a `busy` outcome also carries the calls that were put off)
Amended by: [ADR-1173](../cycle-observation/1173-keep-what-a-document-check-read-when-its-turn-ends.md) (the abandoned scan of a document check keeps what it read)
Amended by: [ADR-1205](slot/1205-give-the-questions-of-a-document-check-a-time-of-their-own.md) (a document check asks for 10 minutes after its reading, also past both bounds)
Related: [ADR-0960](0960-show-who-holds-the-knowledge-cycle-slot.md) (the slot's reading; this is the third change it names), [ADR-0962](0962-read-the-days-ci-runs-outside-the-full-cycle.md) (the first), [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md), [ADR-0587](../../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md), [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md), `pli_c8c79a97`

## Context

One full knowledge cycle runs on the Mac at a time, and the others wait. When a repository waits, only convergence gives way, after its current stage. Every other step runs to its end however long that takes. An upgrade is given way to everywhere, but a repository is not.

The host log has 715 cycles from 2026-12-24 to 2026-12-25T22:38Z. In the day before 2026-12-25T08:10Z, 302 cycles held the slot for 126 seconds at the median, 1,333 at p95, and 9,098 at most. After the CI reading left the cycle (ADR-0962), 13 cycles of CLI 0.106.0 and 0.106.1 in about 2.7 hours still held it for up to 4,613 seconds. That cycle spent 2,909 seconds in freshness preparation and 1,587 in terminal skill observation, with 71 and 60 seconds of CPU. It mostly waited; what it waited for is not known.

No single step is the cause. These ran longer than 300 seconds in the 715 cycles, by step and longest time:

| Step                  | Cycles | Longest, seconds |
| --------------------- | -----: | ---------------: |
| convergence           |     69 |            3,964 |
| freshness preparation |      6 |            2,909 |
| owner turns           |      6 |            4,494 |
| terminal skills       |      1 |            1,587 |
| retention             |      1 |              560 |

So the bound belongs to the hold, not to one step.

## Decision

Time counts from the cycle's admission, and it matters only while another repository waits. A cycle nobody waits for runs to its end.

- **After 10 minutes the cycle starts no further step.** It ends where it would end for a waiting upgrade. Owner-turn work is several parts that each settle their own writes, so the cycle can also end between two of them.
- **After 20 minutes it also gives up unpaid work in flight, and starts no further provider call.** Unpaid work is a repository scan, an observation, or a wait for a check slot: a waiting upgrade may already abandon it, and nothing is charged for it. The bound is longer than the share, so a step that starts just within the share has time to end.
- **A provider call in flight runs to its end.** Only a waiting upgrade still abandons one (ADR-0587). An abandoned call stays charged: it uses up one call of its batch's budget or one attempt of its review, and a freshness cross-check settles as unavailable. ADR-0587 accepts that because upgrades are rare. Repositories wait for each other all day, so a batch could lose its whole budget without one answer. Each call has a limit of its own, 5 minutes for a review or a freshness call and 10 for a normalization.
- **Terminal skill observation takes 5 minutes.** It comes first in a cycle and its queue has no limit. It stops before its next turn, leaves the rest queued, and the cycle goes on with the other steps. Like one that an upgrade stopped, it says nothing of the turns it did not reach, so it neither clears nor adds to an earlier failure of the step. A failure of its own after the last turn, such as a use record it cannot refresh, is kept whether or not it was stopped.
- **Work that writes runs to its end.** A canonical integration, an applied normalization, and retention are never cut. A hold can pass the bound by the length of such a step.
- **An upgrade is still given way to at once.**
- **An outcome that could not be recorded is said however the cycle ends.** Owner-turn work reports each as it happens. A cycle that gives way, between two parts or after the last one, carries them in its `busy` outcome as `ownerTurnsUnkept`, since the result of the work is dropped with it.
- **The cycle says whom it gave way to.** Its outcome is `busy` with reason `knowledge_cycle_yielded_to_waiting_repository`. What is left stays due, as for an upgrade, and the reason carries no private data.
- **A hold past the bound is shown.** The slot in `lervo knowledge convergence status` and the `knowledge_cycle_slot` attention item carry `pastBound`. It is true when something waits and a cycle has held the slot for 20 minutes. An upgrade has a limit of its own and is never marked.

Work in flight listens for a signal instead of polling (ADR-0602). The hold sends that signal once, at the bound. A repository that starts to wait later wakes the holder itself, once per holder, as only an upgrade did before. No timer runs once the hold ends.

## Alternatives

- **One bound for everything.** At 10 minutes it would throw away scans and calls that were about to end. At 20 minutes it would start new steps that others then wait for.
- **Release the slot while the cycle goes on.** Two cycles would then run at once, which the slot exists to prevent.
- **Pause a scan and queue again.** The repository can change while it waits, so the scan would have to start again anyway.
- **Give up the call and return its charge.** The provider may have spent the tokens already, so the budget would no longer bound what a batch costs.
- **A limit for each step.** The steps that ran long differ from day to day, so the list would grow with each case.

## Consequences

- A repository waits at most about 20 minutes for one holder, plus the provider call in flight, which has at most 10 minutes left, and the step that writes, if one runs.
- The second call that a rejected answer gets (ADR-0752) is a new call, so past the bound it does not start. The first call stays charged, as any rejected answer does.
- An abandoned scan of convergence discovery is lost and starts again in the repository's next turn. If it always takes longer than 20 minutes while others wait, it never ends. The scan of a document check goes on from the files the abandoned one read (ADR-1173). In the 715 cycles, a scan took 34 seconds at p95. Repeated outcomes with the new reason in the host log would show it.
- Steps late in a cycle can be left for a later turn. Replayed on the 715 cycles, the steps before convergence used up the 10 minutes in 11 cycles, never more than two in a row for one repository, so convergence is put off but not starved.
- The replay does not show how the waits change. That needs a day on an installed build.

## Verification

- `packages/repository-knowledge-runtime/test/full-cycle-hold-bound.test.ts`: both limits, no limit while nothing waits, an upgrade at once, a provider call given up for an upgrade only, whom the cycle gave way to, and the one signal at the bound.
- `packages/repository-knowledge-runtime/test/provider-call-hold-bound.test.ts`: a call in flight ends past the bound; a batch's call is put off more often than its budget allows, is charged nothing, and still finishes; an upgrade still abandons the call.
- `packages/repository-knowledge-runtime/test/upgrade-preemption.test.ts`: a call and unpaid work each ask their own question.
- `packages/repository-knowledge-runtime/test/full-cycle-admission.test.ts`: a repository that starts to wait wakes the holder once.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts`: a resident bounds its cycle from the admission on, and a hold that ended before its bound sends no signal later.
- `packages/repository-knowledge-runtime/test/long-stage-upgrade-yield.test.ts`: terminal skills stop at their share, keep an earlier failure, and the cycle goes on; a failure of their own after the share or an upgrade is kept; a spent share starts no freshness preparation; a scan past the bound is abandoned with the new reason.
- `packages/repository-knowledge-runtime/test/owner-turn-capture-work.test.ts`: no further part of owner-turn work starts once the cycle gives way, asked after every part.
- `packages/repository-knowledge-runtime/test/worker-boundaries.test.ts`: what the owner-turn work could not record is said when the cycle gives way between two parts, right after the last one, and on a host that does not own convergence; rules it did not get to apply are not recorded as applied.
- `packages/repository-knowledge-runtime/test/full-cycle-slot.test.ts` and `apps/cli/test/knowledge-cycle-slot.test.ts`: when a hold is past its bound, and how it reads.

The limits are in `packages/repository-knowledge-runtime/src/full-cycle-hold-bound.ts`, and the share of terminal skills is in `packages/repository-knowledge-runtime/src/terminal-skill-observation.ts`.

## Rollout

1. The change lands in one pull request and reaches the Mac with the next CLI release.
2. After one installed day, the hold times are read from the host log against the day before 2026-12-25T08:10Z: p50, p95, the longest, and how many passed 20 minutes while others waited.
