# ADR-1025: Settle a stale document finding in one reserved turn

Status: `accepted`
Decision date: 2026-12-27
Amended by: [ADR-1070](1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (a finding that asks nothing gives its slot to the next one, and an edit of a linked file no longer rejects a proposal), [ADR-1184](answers/1184-settle-stale-documents-one-after-another-while-a-turn-has-calls.md) (decision 4: the turn goes on to the next finding while it has calls), [ADR-1205](../../maintenance/admission/slot/1205-give-the-questions-of-a-document-check-a-time-of-their-own.md) (the bound of ADR-0982 on a reserved turn: its questions get a time that starts when the reading ends)
Amends: [ADR-0972](0972-keep-answered-freshness-pages-when-the-next-call-waits.md) (a paged finding may not make all its calls in one turn), [ADR-0978](../../maintenance/admission/0978-let-convergence-finish-one-batch-in-a-turn.md) (only convergence has a bound of its own), [ADR-0881](../../maintenance/admission/0881-give-owner-turn-work-its-own-provider-call.md) (document upkeep shares a quantum of one call), [ADR-0493](../../maintenance/0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a scheduling quantum holds one provider call)
Related: [ADR-0909](0909-apply-freshness-edits-in-the-store-view-beside-queued-convergence.md), [ADR-0943](0943-depend-on-a-referenced-directory-existing-not-on-its-content.md), [ADR-0982](../../maintenance/admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md), [convergence budgets](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/budgets.md), `pli_fb0aba18`, `pli_0b265ef6`

## Context

Stale document findings grow faster than they settle. In the 24 hours after CLI 0.106.2 was installed (2026-12-26T03:27Z), they went from 81 to 93 in `lervo` and from 2 to 19 in `argo`.

Every third cycle reserves a preparation turn, and that turn made one provider call. A finding of four pages takes four calls to ask and four to review, so it took eight reserved turns, about ten hours. The files it stands on do not hold still that long. The finding for `docs/specs/background-knowledge-convergence/runtime/cli-wrappers/watch-and-cleanup.md` in `lervo` shows it:

| Time (UTC)           | What the reserved turns did                       | Tokens |
| -------------------- | ------------------------------------------------- | -----: |
| 12-26 03:47 to 12:44 | asked four pages, one a turn                      | 30,163 |
| 12-26 13:51          | reviewed the first page                           | 12,956 |
| 12-26 17:37          | rejected the proposal with `source_changed`       |      0 |
| 12-26 17:37 to 23:21 | asked the four pages again                        | 30,182 |
| 12-27 00:46          | reviewed the first page                           | 12,937 |
| 12-27 01:43          | rejected the proposal with `source_changed` again |      0 |

About 86,000 tokens settled nothing. It is a `safety` finding, so it comes first in every turn, and the findings behind it were not reached.

The call is not what makes a turn long. In nine reserved turns of `lervo` that observed the repository and made one call, preparation took 74 to 346 seconds. In six that observed it and made none, it took 42 to 239 seconds. Two that made one review call and observed nothing took 29 and 45 seconds. More calls in one turn therefore save observations that later turns would repeat.

ADR-0972 rejected all calls in one turn because of the slot, and left open how often a linked file changes during the review. Here it happened in both rounds that reached a review.

## Decision

1. **The reserved preparation may make eight provider calls in one resident turn.** That is what a four-page finding takes when nothing needs to change. `FRESHNESS_PREPARATION_CALLS_PER_TURN` in `packages/repository-knowledge-runtime/src/freshness-preparation.ts` holds the number, and the host owns it, as in ADR-0978.
2. **A proposal of no change is reviewed in the turn that made it.** After the first cycle, one more runs when a review is due that today's token budget can pay, calls are left, and nothing the turn must give way to is waiting. It reviews the waiting proposal and does not observe the repository again.
3. **It gets calls only while the shared one is left, and what it spends is taken from it.** Convergence then makes no provider call in that turn. It still gets two turns of every three.
4. **One finding is still admitted per reserved turn.** ADR-0909 stands in this.
5. **Each answer is stored with its tokens before the next call.** One call a turn lost at most one answer when the process died. Eight calls would lose up to eight, with their tokens missing from the day's budget. A page's answer and its tokens go into the cycle state in one write. For a review, the day's tokens are written first and then the pages agreed so far on the candidate. `freshnessSpendRecord` in `packages/repository-knowledge-runtime/src/freshness-spend-record.ts` owns this, and the end of the cycle adds only what was not stored yet.
6. **A turn told to stop leaves the finding waiting.** The stop used to read as a failed call, so the proposal was empty and the finding was rejected with `candidate_invalid`. Now no call starts after the stop, and a call cut short is deferred with `knowledge_capacity_unavailable`, as one abandoned for an upgrade is (ADR-0587). It may have spent tokens, so it is charged at its bound. The same holds for a second ask of a review page, which was not charged before.

Each call still needs host admission, so one background call runs at a time while turns run (ADR-0810). ADR-0982 still bounds how long a cycle holds the slot while another repository waits, and a waiting upgrade still ends the turn. The daily and per-candidate token budgets do not change. No event, state, or reason code is added; the cycle's result gains `reviewDue`.

## Alternatives

- **Admit more findings in a turn.** The first finding would still never settle. About 18 reserved turns run a day, and one page costs about 14,000 tokens to ask and review, so a day of 150,000 tokens pays for about ten small findings. The budget would run out before the turns do.
- **Reserve a turn more often.** Each reserved turn may observe the whole repository, which is its longest part, and convergence would get fewer turns.
- **Keep a proposal whose linked file changed.** The proposal would then rest on evidence that no longer holds, which ADR-0943 rules out.
- **Pass over a finding that keeps being rejected.** A safety finding would then wait longest.

## Consequences

- A four-page finding can settle in one reserved turn instead of eight, for the same number of calls.
- A repository can hold the slot longer in a reserved turn. The two review-only turns suggest 30 to 45 seconds a call, so seven more calls add about four to five minutes at most. ADR-0978 gives the waits to compare with.
- Convergence loses its provider call in a reserved turn where preparation makes one, as before.
- The cycle state is written once more for each answered call.
- The daily token budget is likely to be the next limit.

## Limits

- Whether findings settle faster than new ones appear is not known until one day is measured on an installed build.
- A finding of more than four pages still needs more than one turn.
- A process that dies during a call, or before its answer is stored, still loses that one answer and its tokens. One that dies between the two writes of a review asks that page again, and both asks are counted.
- How often a preparation turn dies or is told to stop is not known.
- A provider pause stops this work as it stops all background calls. Six of the 18 reserved turns of `lervo` in the measured period ended with `provider_not_admitted`.

## Verification

`packages/repository-knowledge-runtime/test/freshness-preparation.test.ts`:

- One turn asks and reviews a finding of four pages with eight calls, and spends the shared call.
- With one call a turn and a changed source that moves between turns, the finding does not settle. With the bound it does. A linked document that moves no longer matters (ADR-1070).
- The turn leaves the review for later when it must give way, says why when the calls run out inside the review, and makes no review call when the day's budget cannot pay one.
- It goes on to the next finding while calls are left ([ADR-1184](answers/1184-settle-stale-documents-one-after-another-while-a-turn-has-calls.md)).
- It makes no call once the shared one is spent.
- A turn that dies after three or six calls leaves their tokens stored, and the finding still settles with eight calls.
- A turn told to stop before a call or inside one rejects nothing. The finding settles later, and a call cut short is charged.

`packages/repository-knowledge-runtime/test/upgrade-preemption-review-calls.test.ts`: a stopped cycle starts no call, and an abandoned second ask of a review page is charged.

`packages/repository-knowledge-runtime/test/loop-progress.test.ts`: the resident passes the bound.

## Rollout

1. The bound, the tests, the specifications, and this record land in one pull request.
2. The change reaches the Mac with the next CLI release.
3. After one installed day, the stale findings of `lervo` and `argo` are counted again, with the settled and rejected proposals, the tokens, and each repository's wait for the slot.
