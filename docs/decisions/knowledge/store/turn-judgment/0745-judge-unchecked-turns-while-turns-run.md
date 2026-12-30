# ADR-0745: Judge unchecked turns while turns run

Status: `accepted`
Decision date: 2026-12-06
Amended by: [ADR-1140](../../maintenance/admission/1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (the worker turn has no call that its owner-turn work shares, so no call of this decision stands outside one)
Amended by: ADR-0753 (a violation the resident finds is held at the session's next Stop), ADR-0757 (no judgment over a record that cannot be read), ADR-0764 (the resident judges an unchecked correction too), [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md) (one cycle judges every due turn, and a held call is asked again)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("A session with no next turn" and "The backlog's bound"), [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (a second purpose outside the share's spacing), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Unfinished)
Related: [ADR-0733](../0733-place-a-new-owner-rule-outside-the-foreground-share.md), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md)

## Context

ADR-0738 records a turn as `unchecked` when its `Stop` cannot finish the judgment, and promises a later judgment. Two paths give it: the session's next `Stop`, and the knowledge resident "only while no turn runs". On 2026-12-06 the product owner opened pli_936081fd: from 15:00 UTC on, 39 rule results in 24 turns were left `unchecked`.

- **The resident never ran.** `runOwnerRuleTurnRejudgeCycle` returned `yielded` whenever any open-turn marker in the repository had moved in the last ten minutes, and its calls used the `idle_only` admission purpose, which the host refused while a turn ran. From 14:00 to 16:06 UTC the project's sessions ran 95 turns, and at no second in that window was every turn closed. At 16:17 UTC none of the record's 113 entries carried `residentAttempts` or `residentJudgeCalls`, so the resident had made no judgment call at all.
- **A session with no next turn keeps its turns unchecked.** The two oldest unchecked entries at 16:17 UTC were Mira's turns of 14:21 and 14:25, in sessions that had no later `Stop`. Only the resident can judge them.
- **The next `Stop` cannot judge a long turn either.** It judges the earlier turn within its own deadline of 17 seconds. Noel's turn of 14:48 timed out again at 16:06, and Sena's of 15:14 at 15:55.
- **A turn without a transcript range has no later judgment.** A turn judged from its last message alone (`basis: last_message`) keeps no text to read again. Eren's turn of 15:01 was one; it stayed `unchecked` for a day, though nothing could judge it.

The cause: the only path that can judge a long or orphaned turn waits for a moment when no turn runs, and with nine agents working that moment does not come.

## Decision

### The resident judges while turns run

- **No early yield.** The rejudge cycle runs every resident cycle, whether a turn runs or not. It still takes one unchecked turn per run, the oldest (one cycle now runs it until none is due, [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md)), and still sends the judgment and its checks one call at a time.
- **Admission purpose `owner_rule_turn_rejudge`.** It replaces `idle_only`. While a turn runs, the host admits it on a placement call's terms ([ADR-0733](../0733-place-a-new-owner-rule-outside-the-foreground-share.md)): it skips the foreground share's 15-minute spacing and records no share grant, so a running turn's own knowledge work finds the share as it was. It runs one call at a time, waits while the provider is paused, and keeps oldest-waiter fairness and the ten-minute admission expiry. With no turn running it takes the idle two-call limit, as before.
- **Bounds that stay.** Each turn gets at most two resident attempts and three resident judgment calls (ADR-0738). The calls do not spend the cycle's provider quantum. A call the host holds back, because another call is in flight or the provider paused, costs the turn nothing.

### A turn nothing can judge reads as unjudged at once

An `unchecked` entry whose `transcript` is null reads as `unjudged` when it is read, instead of after 24 hours. Its reason stays. `rule_compliance_unchecked` counts it with the turns of the last day that went unjudged, so the count of `unchecked` turns holds only turns a later judgment can still finish.

### New state

- **Purpose `owner_rule_turn_rejudge`** in the host admission request, and **admission mode `owner_rule_turn_rejudge`**, which enters the admission observation hash. Privacy: closed codes. Failure meaning: none of their own. A refusal is `knowledge_foreground_yield` (another call in flight) or `knowledge_provider_paused`, and the turn waits for a later cycle.
- **The `idle_only` purpose is removed.** Its only caller was the rejudge cycle. A waiting admission row with that purpose, left by an older resident, expires as any waiting row does.
- **The rejudge result `yielded` is removed.** The cycle answers `idle`, `unavailable`, `judged`, or `deferred`.

## Rejected alternatives

- **Take the foreground share.** The share admits four calls an hour for all background work. One turn's judgment and its checks need up to three calls, so the share would go to the backlog and capture would wait.
- **Wait for quiet hours.** That is the current design, and the record shows it does not drain during the working day.
- **A longer deadline for the next `Stop`.** Claude Code ends a `Stop` handler at 30 seconds and the context server at 20, so the `Stop` cannot wait for a long turn's judgment. It also does nothing for a session with no next turn.
- **Keep the last message of a `last_message` turn.** The record would then hold a whole agent message for every such turn. The judgment's evidence is not kept for any other turn.

## Consequences

- While turns run, the resident makes up to three judgment calls per unchecked turn beside them, each with one check per suspected violation, one call at a time.
- A running turn's background call may find the host's one slot taken by a rejudge call and yield for that cycle, as it would behind a placement call.
- `unchecked` in the attention report and in `lervo knowledge rules violations` now means a turn a later judgment can still finish.

## Verification

- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: while a turn runs and the share is unspent, a rejudge call and its two checks are admitted and leave the share unspent, so a capture after them is admitted through the share. Another call in flight holds a rejudge call, a spent share does not, and a paused provider does.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: with a turn running, the cycle judges the oldest unchecked turn, one call at a time.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-governed.test.ts`: through the governed call with a turn running, every call asks admission as `owner_rule_turn_rejudge`, and the cycle's quantum is untouched.
- `packages/repository-knowledge-runtime/test/governed-placement-call.test.ts`: a rejudge call is not held by a spent quantum and asks admission with its purpose.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-judgments.test.ts`: an unchecked entry without a transcript range reads as `unjudged` and keeps its reason.
- **On the host.** After the release, a turn left `unchecked` during working hours is judged by the resident within one cycle of its `Stop`, and the record shows no `unchecked` entry older than one cycle except those whose resident attempts are spent.
