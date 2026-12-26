# ADR-0770: Hold a turn only for missing actions, and count language breaks

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("A violation is sent back in the same turn"), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (which violations the next `Stop` takes, and Visible), [ADR-0747](../../../coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) ("The turn is held once"), [ADR-0731](../../../coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md) ("Amendment: a held turn does not write its message again"), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [next steps](../../../../specifications/knowledge/work-records/next-steps.md), [names](../../../../specifications/knowledge/work-records/names.md), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md) (`owner_rule_violated`)
Amended by: [ADR-0878](0878-end-a-held-turn-with-no-words-after-its-actions.md) (the closing text allows no line after the actions), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (a language break goes back at the next tool call), [ADR-0945](0945-count-what-both-paths-sent-back-and-what-followed.md) (what its item counts)
Amended by: [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md)
Related: pli_958c364791589567f660e58c, pli_6319f80412670bce663a0ef2, pli_bc479ac6c76fb5d5cb92d161

## Context

A provider's `Stop` hook runs after the model has stopped its answer, so every hold comes after the last message is already shown. Until this change, each kind of hold wrote its own ask, and the asks disagreed:

- `HELD_MESSAGE_SHOWN` in `terminal-stop-decision.ts`, which every record check's hold ends with since pli_f04ac257, said: "Your last message is already shown, ... so do not write it again, whatever this hold is for".
- The owner-rule hold in `turn-judgment-hold-text.ts` said: "Put it right before you end, for example by writing the message again as the rule asks, such as in the conversation's language", and its promise branch said: "or write the message again without the promise".

ADR-0731's amendment for pli_f04ac257 had kept the second kind on purpose: "A hold for an owner rule the turn broke (ADR-0738) may still ask for a message to be rewritten; that is a different message, not a repeat." In practice it was a repeat. pli_bc479ac6 recorded that Bora's reply at 00:53:23Z on 2026-12-08 was held for an unrecorded promise and sent again whole at 00:53:51Z. pli_6319f804 recorded agents writing old progress lines again in Korean, including lines of earlier turns that the team had already read.

The host's turn-judgment record for the last 24 hours, read on 2026-12-08 for pli_958c3647, shows where the asks came from:

| What                                                                      | Count |
| ------------------------------------------------------------------------- | ----- |
| Judged turns                                                              | 787   |
| Confirmed violations                                                      | 389   |
| Of them, the conversation-language rule (`rule_c57d6e8be3fe72776cb83c26`) | 339   |
| Held violations                                                           | 286   |
| Of them, the conversation-language rule                                   | 244   |
| Language violations still awaiting a hold                                 | 95    |

A language break is in a message already shown, so the only thing a hold could ask for it is that the message be written again.

The cause: the `Stop` hook holds only after the message is shown, yet each kind of hold wrote its own ask, so the owner-rule and promise holds asked for the shown message again while the record holds said never to.

## Decision

### One rule for every hold

`joinStopBlocks` owns the rule. It joins the reasons of every turn-end check that keeps the turn open, and the answer ends with `HELD_MESSAGE_SHOWN` exactly once. A reason that already carries it gives it up, so joining an answer again says it once. A hold asks only for actions the turn left undone, such as a missing record, a hand-over, or work a rule asks for. No hold asks for a shown message to be written, sent, or said again.

- The owner-rule hold ends: "Put it right before you end by acting: do what the rule asks that the turn left undone, or give that work a record. Then end the turn; the next Stop lets it end."
- The promise hold asks only for a record for each promise, named with `lervo work next`.
- `recordBlocks`, which added the line only for record checks, is removed.

### A language break is counted, never held

A rule placed in `every_reply` that fixes the conversation language (`fixedLanguage` in the rule set) never holds a turn. Its violations are judged and recorded as before, and since ADR-0854 they go back at the session's next tool call. No hold takes them: not the turn's own first `Stop`, and not the session's next first `Stop` under ADR-0753. A turn that broke only that rule ends without a hold.

- **The same test everywhere.** The hold reads `fixedLanguage` from the turn's rules. `lervo knowledge rules violations` and the `owner_rule_violated` attention item read it from the same built set.
- **The rules cannot be read.** The report and the attention item then show no violation as counted, and the report says that a language break may show as awaiting a hold that never comes. The hold already does not run when the rules cannot be read.
- **The record is unchanged.** Entries keep their schema. An entry does not say which of its violations its hold named, so a language violation on any held entry, one held before this change included, shows as counted. The record keeps seven days, so this misreads only a hold of that week.

### Visible

- `lervo knowledge rules violations` shows a counted violation as `counted, not held` or `after the turn was held; counted, not held`, never as `not held yet`, and never as held or put right when its turn was held for another rule. Its JSON gives `countedRules` at the top and `counted` on each violation, and `held`, `holdAwaited`, `putRight`, and `correctionUnchecked` are false or null for a counted one.
- The command and the attention read let every read settle before they answer. With `Promise.all`, a refusal for an unreadable judgment record returned while the rule set build still wrote `delivery/repository-rules.json` under the state directory.
- `owner_rule_violated` for a counted rule carries `counted: true`, and its `sentBack` counts only what went back at a tool call (ADR-0945). Its instruction says that the rule's breaks never hold a turn, and asks the agent to keep it in the turns ahead. The attention line prints `never held` in place of the turns held.

### A contract test guards the rule

`apps/cli/test/stop-hold-contract.test.ts` reads every string literal of the hold sources through the TypeScript parser: `terminal-stop-hook.ts` and `terminal-stop-decision.ts`, each CLI module either imports directly, each `*-stop.ts` file, `turn-judgment-hold-text.ts`, the reconciliation messages, and the package freshness turn-end check. The sources come from the imports, so a block the hook writes itself, such as a worker's, is read too. It fails when one asks for a message again: `write`, `send`, or `say` followed by `again` or `over` in the same clause, or `repeat`, `restate`, `rewrite`, or `resend`. A `not`, `never`, or `n't` right before the ask, with at most one word between, makes it a prohibition. A negation elsewhere in the clause, as in "again in the conversation's language, not in another", leaves the ask standing. The test also checks that `joinStopBlocks` ends with `HELD_MESSAGE_SHOWN` once and is stable when joined again, and that every branch of the owner-rule hold text, joined, asks for nothing again.

## Consequences

- A held turn never shows the same message twice in the conversation.
- About 85% of the last day's holds for owner rules came from language breaks. Those turns now end without a hold, and their breaks reach the agent through the repeat line from the second turn and `owner_rule_repeated` from the third ([ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md)), which already count every confirmed violation.
- A language break gets no correction at a `Stop` to judge. What its session's next judged words did is read from its send-back at a tool call (ADR-0945).
- A future hold kind that asks for a message again fails the contract test before it ships.
