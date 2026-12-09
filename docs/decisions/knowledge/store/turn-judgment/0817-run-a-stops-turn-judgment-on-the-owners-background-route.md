# ADR-0817: Run a Stop's turn judgment on the owner's background route

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("Who answers"), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Two calls)
Related: [ADR-0612](../../../execution/providers/admission/0612-choose-models-by-role-from-one-selection.md), [ADR-0723](../../../execution/providers/admission/0723-leave-effort-to-the-provider-unless-the-owner-chose-one.md), [ADR-0796](0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md)

## Context

ADR-0796 left one cause open. After a `Stop` judged only its own turn, a single judge call still ran past the 21.6 seconds it had: Juno's latest turn in 3 of 3 runs and Eren's in 1 of 3. pli_4e32959d asked whether thinking, output, or the host takes that time.

The requests and answers, replayed on this Mac through the same provider command the `Stop` runs (`claude --print` with the judgment's instruction and schema on `haiku`, which is `claude-haiku-5-5`), at a load average of 32 to 46:

- **A turn of Haru's that timed out at 08:57:51** (18 rules, a request of 21.7 KB, 28 messages, 28 actions), three runs at the provider's default effort: 24.4, 28.3, and 27.0 seconds; 19.7 to 21.9 seconds of it inside the provider API. Each answer used 4,430 to 5,035 output tokens, of which 3,993 to 4,660 were thinking. The answer itself is about 600 characters.
- **Thinking does not turn off.** `MAX_THINKING_TOKENS=0` gave 25.1 and 17.3 seconds with 4,782 and 3,354 thinking tokens. The setting `alwaysThinkingEnabled: false` gave 20.7 seconds with 4,093. The model's adaptive thinking follows only the effort.
- **Host and process time** is the wall time less the provider's own duration, 1 to 4 seconds, plus 1 to 2.5 seconds inside the CLI. It is not the cause.

The same comparison on two more turns, default and `low` effort alternating, three runs each at a load average of 36 to 40:

| Turn           | Effort  | Wall (s)            | API (s)          | Thinking tokens      |
| -------------- | ------- | ------------------- | ---------------- | -------------------- |
| Juno, 08:40:20 | default | 24.50, 18.95, 17.11 | 20.3, 17.8, 12.9 | 4,551, 3,779, 2,678  |
| Juno, 08:40:20 | `low`   | 16.52, 12.72, 17.86 | 10.7, 11.3, 13.0 | 2,085, 2,200, 2,628  |
| Yuna, 08:55:23 | default | 29.30, 45.99, 35.19 | 25.2, 44.9, 33.2 | 5,512, 10,345, 7,256 |
| Yuna, 08:55:23 | `low`   | 23.25, 24.23, 23.62 | 21.4, 21.0, 20.5 | 4,846, 4,397, 4,294  |

Haru's turn at `low`: 19.9, 22.9, and 19.5 seconds, with 2,098 to 2,423 thinking tokens.

The owner's selection on this Mac routes `background` to `claude@low`. Scope derivation (`apps/cli/src/knowledge-rule-scope-ask.ts`) and the resident's judgment of the same turn (the governed capture of `owner-rule-turn-rejudge-cycle.ts`) take that route. The `Stop`'s calls did not: `openTurnJudgmentAsk` in `apps/cli/src/turn-judgment-ask.ts` passed the strategy's fast model and no effort.

Cause: a `Stop`'s turn judgment did not read the owner's `background` route, so its judge call ran at the provider's default effort, and on a turn with 17 to 19 rules its thinking reached 4,000 to 10,000 tokens (20 to 45 seconds in the API), past the 21.6 seconds it had.

## Decision

- **The `Stop`'s calls take the `background` route.** The judge call and each check call use `modelCallOptions(selection, "background", provider)` for the provider the strategy runs, as scope derivation and the resident's judgment do. One turn is judged with the same model and effort at its `Stop` and in the resident.
- **What a route leaves unset stays as before.** A route without a model keeps the provider's fast tier. A route without an effort sends none, and the provider's default applies. Lervo still chooses no effort itself (ADR-0723).
- **The record names the model used.** The judgment's `judge` field records the model the call ran on, the route's when it names one.

## Rejected alternatives

- **Lervo sets `low` for the judgment.** ADR-0723 leaves effort to the provider unless the owner chose one. ADR-0796 also rejected this choice by Lervo.
- **Turning thinking off.** Neither the environment variable nor the setting changed the thinking tokens, as measured above.
- **Splitting the rules across parallel calls.** On Yuna's turn at `low`, at a load average of 26 to 30: two calls of nine rules took 10.2 to 13.6 and 15.4 to 23.5 seconds; three calls of six took at most 21.8, 15.4, and 16.5 seconds per round. Each call repeats the turn's words, and three calls used about 1.5 times the thinking tokens of one. Nine rules judged one at a time used 8,018 thinking tokens against 4,294 to 4,846 for all eighteen together, so no single rule takes the time, and splitting does not bound it.
- **A longer deadline.** The launcher waits 25 seconds and the providers end the handler at 30 (ADR-0784).

## Consequences

- With the owner's `background` route at `low`, Juno's and Haru's turns above fit the 21.6 seconds in 5 of 6 runs; Haru's second run at `low` took 22.9 seconds.
- Yuna's turn (18 rules, 21 messages, 46 actions) still takes 23.3 to 24.2 seconds at `low`. That judgment misses its `Stop` and is left `unchecked` for the resident, which judges it with the same route and holds a confirmed violation at the session's next `Stop` (ADR-0796). The thinking grows with the rules and the length of the turn; pli_302c944517a1d361b5526700 records the bound for it.
- What the judge finds depends on the effort. In the runs above, Juno's turn had rules 8 and 13 found broken at the default effort and rule 13 alone at `low`; Haru's had rules 9 and 10 found broken only at the default. Every violation still needs its check to agree. The `Stop` and the resident now judge a turn alike.
- ADR-0796 measured `low` saving about one second of six on shorter turns at a load average of 7 to 10. On the long turns here it saves 4 to 22 seconds.
- An owner with no `background` route keeps the previous calls: the fast tier and the provider's default effort.

## Verification

- `apps/cli/test/turn-judgment-ask-route.test.ts`:
  - "takes the background route's effort and keeps the fast tier without a route model": with `background` routed to `claude@low`, the runner gets effort `low` and the fast model, and the judgment records the fast model. Without the effort passed on, it fails.
  - "takes the route's model and records it as the judge": a route to `claude-sonnet-5-5` at `medium` reaches the runner and the record. Ignoring the route's model makes it fail.
  - "names no effort without a background route": no effort, the fast model.
  - "names no effort when the route is for another provider": a route for another provider does not reach the call.
- **On this Mac, after the install.** The same four turns of ADR-0796, three runs each through the real `Stop` path, give a p90 below the 22.0 seconds measured there, and the judge calls run at the route's effort. Pending until the release is installed.
