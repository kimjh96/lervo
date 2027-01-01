# ADR-0856: Bring an action rule only at the acts it governs and at the hand-over that decides them

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0729](../0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (where `edit` arrives, and which acts a rule about a decision governs), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope)
Amended by: [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md) (a shell statement Lervo does not model selects the rules for editing as a possible write), [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md) (the rules for editing also come at the call after a commit in another checkout)
Amended by: [ADR-0970](0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md) (the start after an emptied context also prints the rules for the files the turn wrote), [ADR-1050](1050-give-every-session-the-rules-its-words-are-judged-by-whatever-act-their-scope-names.md) (a rule judged in words is held from the session's start), [ADR-1078](1078-give-an-emptied-context-the-rules-for-the-acts-its-session-took.md) (the start after an emptied context also prints the rules for the kinds of act the session took), [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (any later call brings the rules for editing for files a command wrote)
Amended by: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md)

## Context

A rule is in its place when it reaches the agent just before the decision or the act it governs, and does not reach acts it does not govern. Two measured gaps break that.

**Reads bring the rules for editing.** `knowledgeScopeMatch` selected, at a read, the rules scoped to `edit` with no paths. A call Lervo does not classify, such as `git status` or `lervo work list`, reaches delivery as a read with no paths (`apps/cli/src/terminal-knowledge-hooks.ts`), so it brought them too. On 2026-12-19 the store held 10 active rules scoped to `edit` with no paths, 7,141 characters together: inward dependencies, no hardcoding, one responsibility per module, root causes, variation through ports, folders by owner, focused tests, one Mac host, cost that does not grow with history, and a minimal public surface. From 2026-12-12T10:01Z to 2026-12-19T14:14Z, the `lervo` project's store recorded 13,796 tool-call deliveries that answered with context in 34 sessions. Those 10 rules were 6,790 of the 13,409 rules carried in full (50.6%) and 37,519 of the 61,654 rules named by ID for space (60.9%). The same rules also arrived at the writes they govern: 1,558 times in 1,029 of the 2,315 denials.

A context answer to a tool call is a read or a call Lervo does not classify. A write or an action that selects an undelivered `normal` rule is denied instead (ADR-0729), and all 10 rules are `normal`. Delivery records do not carry the call kind yet; pull request #1906 proposes it.

**A decision is made where no act is.** `rule_4506ba89` ("Batch releases instead of releasing each change individually") is scoped to `release`. On 2026-12-19 an agent decided in words and through `lervo work assign` that one fix would be released alone. No release command ran, so the rule was never selected. Of 51 confirmed breaks from 2026-12-18T00:00Z to 2026-12-19T11:15Z, it is the 1 whose rule did not reach the session in full since its last context reset (pull request #1906).

Derivation followed its instruction in both cases. The instruction said `edit` "reaches the agent at each prompt, read, and write", and named `assign` only as handing work over.

## Decision

### A read brings only rules that name no action

A read, and a call Lervo does not classify, selects the rules whose paths cover it and that name no action, and the rules with no narrower scope. A rule that names actions, `edit` included, arrives only at those acts. Before the act runs, the write or action that selects it is denied with its text until the session holds it (ADR-0729, ADR-0823), so a read is not needed for the rule to arrive first.

A path rule that names no action governs every act on its paths, so a read of those paths still brings it. A session that never writes no longer receives the rules for editing. The turn judgment selects rules with the same match, so a turn that only read is not judged against them either.

### A rule about whether or when an act happens governs the hand-over

Derivation reads the actions with two changes. `edit` reaches the agent at each write and never at a read. A rule that governs whether, when, or how often an act happens also governs `assign`, because an agent decides that act for another one when it hands the work over. `assign` already covers `lervo work assign`, `ask`, and `return`, and `lervo workspace start`. A release rule derived this way is denied at the assign that decides a release, before it runs.

A decision made in words alone has no act to stop, so a rule judged in words reaches every session at its start ([ADR-1050](1050-give-every-session-the-rules-its-words-are-judged-by-whatever-act-their-scope-names.md)). The decision reaches the turn judgment at `Stop`, as [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) describes.

### Scopes decided under the old meaning are derived again

A decision now records `actionScheme: 2`. A derived scope that names actions and lacks it is due at once (`action_scheme`), after unsure decisions on the old map and ahead of retries, without the 7-day wait, because this is a new judgment. On 2026-12-19 that is 17 rules. One resident cycle derives at most 4 rules, so they need at least 5 cycles and 34 provider calls, which wait while foreground work runs. A path scope, an unsure decision, and a taken-back one keep their decision.

## Criteria and denominators

Each figure is measured from the installed build, on real turns, in the project's knowledge store, over a window that starts after every action rule records `actionScheme: 2`.

| Measure                   | Numerator                                                                                                                 | Denominator                                            | Baseline                                        | Target                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------- | ---------------------------------- |
| Deliveries outside scope  | rules that name actions, carried in full or named by ID in a tool-call delivery that answered with context                | all rules carried in full or by ID in those deliveries | 6,790 of 13,409 in full; 37,519 of 61,654 by ID | 0                                  |
| Decisions the rule missed | confirmed breaks of a rule that names actions, whose rule the session did not hold in full since its last `session_start` | confirmed breaks in the window                         | 1 of 51                                         | 0                                  |
| Denials, the cost         | denied tool calls                                                                                                         | `session_start` deliveries                             | 2,315 per 1,685 (1.37)                          | at most 0.5 more than the baseline |

- Once records carry the call kind, a delivery outside scope is counted by that kind instead of by the decision.
- A break counts as missed only when the rule names an action, because rules with no narrower scope reach every session at its start.
- The 10 rules fit within one Claude denial, so one extra denial after a context reset that later writes is expected. More than 0.5 extra per `session_start` reopens this decision.
- Any figure that cannot be measured from the window is reported as unknown.

## Rejected alternatives

- **Deliver every action rule at `assign`.** It would bring commit, push, and review rules to every hand-over, which is the flood again at another act.
- **Add `assign` to `rule_4506ba89` by hand.** It fixes one rule and leaves the instruction that produced it.
- **Keep `edit` rules at reads and shorten them.** Length was not the defect: a rule that governs editing does not apply to reading.

## Consequences

- Reads and unclassified calls carry fewer rules, and fewer of them are cut to IDs for space.
- The first write after a context reset can be denied once more, for up to 7,141 characters of rules.
- Derivation spends about 34 calls once to re-derive the 17 action scopes.
- A write through a program Lervo does not classify, such as `python3 -c`, `npx prettier --write`, or `git apply`, reaches delivery as a read with no paths. Before this decision a pathless `edit` rule was selected for it; now no `edit` rule is, and the call is not denied. The rule reaches such a write only at the turn judgment, which judges a turn with any shell call against every rule. Classifying more programs as writes one by one would be a cage; a general way to see what a shell call wrote is the fix, and it is not part of this decision.

## Verification

- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a rule scoped to `edit`, with or without paths, is selected at a write and never at a read or an unclassified call; a path rule with no action is selected at a read.
- `packages/repository-knowledge/test/knowledge-rule-scope-derivation.test.ts`: both instructions read the new meaning of `edit` and `assign`; a derived action scope without `actionScheme: 2` is `action_scheme`, and a path scope, an unsure decision, and a taken-back one are not.
- `apps/cli/test/knowledge-rule-scope.test.ts`: the resident derives such a scope again in its next cycle, stores `actionScheme: 2` even when the scope it derives is the one it had, and then idles; it derives such a scope before a retry due in the same cycle.
