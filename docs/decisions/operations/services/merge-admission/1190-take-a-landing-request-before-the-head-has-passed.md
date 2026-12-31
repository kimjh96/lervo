# ADR-1190: Take a landing request before the head has passed

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 1: a head that Code quality has not passed may ask)
Related: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 7, which this carries out)
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (who takes the steps)

## Context

A pull request's review and its checks run side by side, and either can end first. `landing.mjs land` refused a head whose checks had not passed yet. So whoever got the approval had to watch the checks and ask at the right moment. An agent that rests while it waits asks late, and agents wrote their own loops around the command.

## Decision

1. **An approved head may ask at any time.** `land` writes the same commit status. While Code quality has never passed on the head, the request also says `awaits-pass`. Every other refusal stays, the approval of this exact head first of all.
2. **Such a head holds back no other.** It joins no landing. The first step that sees the pass drops the words, and the head stands in line from that moment, as if it had been asked for then.
3. **It leaves the queue when its checks end without a pass.** They are read by the rules of a landing's own checks (`landing-verdict.mjs`): a failed or timed out job the required check needs, another required check that failed, a run that stopped three times, or two hours in which nothing moves. The status says `landing_head_not_passed` and the cause. A run that ended without a verdict starts again. A head that conflicts with `main` and has no run leaves at once, because GitHub starts none for it.
4. **A red `main` judges no such head.** Its break fails every pull request on it.

`scripts/quality/lib/landing-early.mjs` decides this, before each step of the queue.

## Alternatives

- **Let the command wait and ask at the pass.** That is the loop agents wrote. The request lives only in that process and is lost with it. On GitHub, any other driver goes on with it.
- **Put the head in a landing before it passed.** A landing would then often fail for a head that its own checks would have named.

## Consequences

- An agent asks once, when the approval comes, and hears either `landing_landed` or the reason.
- Each step asks GitHub about each such head, about four calls. While each requester drove the queue, ten of them took 1,800 REST and 660 GraphQL calls an hour, as its review counted, and 17 would have passed the login's limit of 5,000. A head whose check goes on now costs none of them, and only the landing step asks (ADR-1193).
- The time saved is the gap between a pass and the request. How much that is in a day is not known: the 1.36 hours from request to `main` in ADR-1183 start at the request.

## Limits

- A head that failed only because `main` was red is judged by that failure once `main` is repaired, unless its checks ran again before. Its agent asks again.
- A driver still has to run. Until the landing step of ADR-1183 exists, the queue moves only while a `land` command does.

## Verification

- `scripts/quality/test/landing-early.test.mjs`: another head lands past a waiting one, the pass brings it into the next landing, each end with its words, a rerun, the two hours, a conflict, a red `main`, a withdrawal at the moment of the pass, and the command from the request to `main`.
- `scripts/quality/test/landing-queue.test.mjs`: the request reads back as it was written.

## Rollback

Revert the change. The older code reads a request with `awaits-pass` as none. Those heads leave the queue, also the ones that passed since but that no step saw. Their requesters hear `landing_left_queue` and ask again.
