# ADR-0845: Answer a served Stop once no earlier turn is left to hold

Status: `accepted`
Decision date: 2026-12-19
Amended by: [ADR-0850](0850-answer-a-served-second-stop-before-its-after-hold-judgment.md), [ADR-0907](0907-give-a-judgment-whose-answer-is-out-its-own-time.md) (the parked judgment's time)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("Sent back once": when a served `Stop` holds its own turn), [ADR-0784](0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md) (what a served `Stop`'s answer waits for), [ADR-0799](../../../execution/providers/hooks/0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md) (the answer the server writes), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Sent back once), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Related: [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md), [ADR-0796](0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md), [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md)

## Context

pli_d9088736 reports that on the installed CLI 0.102.7 the `Stop` hook's p50 and p95 both fall in the 15 to 30 second bucket of the hook-times histograms (n=198 on 2026-12-19), while the tool hook fell to p50 at most 110 ms. The `Stop` target is 200 ms.

The installed logs name where a `Stop` spends that time. A copy of the event store and of the turn judgment record, read on 2026-12-19 for 00:00 to 01:35Z:

- The `Stop`'s own stages, from its `execution.stages.observed` events (n=56): `total` p50 1.6 s and p95 5.6 s. The largest are `stop_reconciliation` (p50 0.75 s, p95 2.5 s), `lifecycle_inspection` (p50 0.35 s, p95 1.3 s), and `stop_decision` (p50 0.28 s, p95 1.1 s).
- The turn's own judgment against the owner rules, which the served answer waits for (ADR-0784, ADR-0799): from its `pending` entry to its result, p50 19.2 s over the 57 entries a `Stop` finished. Its judge and check calls to the fast tier take most of it, as ADR-0796 measured (10.4 to 18.7 s).

So about nine tenths of a `Stop`'s time is the turn's own judgment. What the answer gains from that wait is rare: of the 85 first-`Stop` judgments, 6 found a violation and 3 held their turn (two of rule_6521fb1a, one of `lervo_promise_records`); 3 broke only the language rule, which is counted and never held (ADR-0770). 35 ended `unchecked` (22 `timeout`, 13 `check_unfinished`), and the resident judges those later anyway (ADR-0796). None of the 85 had an earlier turn of its session with a violation no hold had reached, the only case in which a `Stop` holds for something other than its own turn (ADR-0753).

Cause: a served `Stop`'s answer waits for its own turn's judgment (`served.finalBlock = judgment.then(...)` in `apps/cli/src/terminal-first-stop.ts`), and that judgment runs fast-tier model calls that take 10 to 22 seconds.

## Decision

- **A served `Stop` answers as soon as it knows it holds no earlier turn.** `turnJudgmentAtStop` takes a `holdsNothing` callback from a `Stop` whose answer is served. The judgment calls it once it knows no earlier turn of the session is left to hold: right after it reads the record when ADR-0753 finds no candidate, or after the rules are read when every candidate broke only counted rules. The `Stop`'s block, and so its answer, settles then with no hold from the judgment; the other checks' reasons are unchanged.
- **The turn's own judgment goes on without a hold.** After `holdsNothing`, the judgment runs its calls as before, parked (ADR-0799), and records its result with no `held` mark. A violation it confirms is one no hold reached, so the session's next first `Stop` holds it through ADR-0753, as it holds a violation the resident confirmed (ADR-0796).
- **A `Stop` with an earlier turn to hold still waits.** When an earlier turn's violation is left to hold, the answer waits for the judgment, which holds that turn and its own as before.
- **An in-process `Stop` is unchanged.** A `Stop` that answers on its own standard output passes no callback; its answer waits for the judgment and holds its own turn, as before.
- **The second `Stop` is unchanged.** A turn a `Stop` holds is still judged after its hold by its second `Stop`. (Amended by ADR-0850: a served second `Stop` answers before that judgment, which runs on parked.)

## Rejected alternatives

- **A shorter judgment deadline.** The judge call alone takes 8 to 13 seconds (ADR-0796); a deadline under it leaves every turn `unchecked` and moves the whole judgment to the resident.
- **Judging only in the resident.** It also ends the wait, but a turn the resident judges is held one turn later just as here, and the resident judges one turn at a time outside the foreground share, so a busy host would leave turns `unjudged`. The `Stop` that starts the judgment at once keeps it inside the 60-second `pending` window it already has.
- **Waiting only for turns likely to break a rule.** Which turn breaks a rule is what the judgment decides; any cheaper guess before it would be a list of cases.

## Consequences

- A served first `Stop` no longer waits for model calls unless an earlier turn is left to hold, so its time is its own stages: p50 1.6 s and p95 5.6 s in the measurement above. Those stages are the next part of the 200 ms target and are not changed here.
- A violation of the turn a `Stop` ends is held one turn later, at the session's next first `Stop`, naming the earlier turn as ADR-0753 does. The agent corrects it then, instead of before its turn ends. Every turn of an agent in a conversation names its next steps or a wait (the work-record next-step check), so an agent with open work runs again and is held then. A session with no later turn holds nothing, as for a violation the resident confirms; `lervo knowledge rules violations` shows the violation as `not held yet` for a day, and `owner_rule_violated` names it to the owner meanwhile.
- A promise the last message makes with no record (ADR-0747) is held at the next turn too. The deterministic next-step check still holds the turn itself when it names no step.
- The judgment's calls run after the answer, while the provider may start the next turn. They are parked as before and take the same provider slot; a process that exits for other work ends them, and the record keeps the turn `unchecked` for the resident (ADR-0799).

## Verification

- `apps/cli/test/turn-judgment-served-answer.test.ts`:
  - "answers before any provider call when no earlier turn is left to hold, and the next Stop holds what it found": `holdsNothing` is called with no call opened; the turn's violation is recorded with no `held`; the session's next `Stop` with a callback does not call it, holds the earlier turn, and marks it `heldBy`.
  - "answers once the rules are read when an earlier turn broke only a counted rule": a candidate that broke only the language rule leaves nothing to hold, so the answer goes before any call.
  - "keeps the in-process Stop's hold of its own turn when no early answer is asked for".
- `apps/cli/test/terminal-context-served-judgment.test.ts`, "answers a first Stop with no earlier turn to hold before its judgment's provider calls end": the served answer is written while the judgment is still parked, and the parked work ends once its calls do.
- **On the host.** After the release is installed, the `Stop` p50 and p95 of the hook-times histograms of servers started after the install, compared with the 15 to 30 second bucket above.
