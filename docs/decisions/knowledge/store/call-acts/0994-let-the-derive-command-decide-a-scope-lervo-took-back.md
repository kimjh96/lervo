# ADR-0994: Let the derive command decide a scope Lervo took back

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0732](../0732-place-an-owner-rules-scope-where-the-rule-is-written.md) (what `lervo knowledge rules derive` derives), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (a taken-back scope)

## Context

`lervo knowledge rules restore <rule-id> --scope` takes a derived scope back, and nothing derived that text again: neither the resident nor `lervo knowledge rules derive`. On 2026-12-24 Lervo took the scopes of two owner rules back, because the derived scopes missed files the rules govern. That was a temporary measure until derivation improved, and [ADR-0891](0891-doubt-about-a-further-area-leaves-a-rule-its-scope.md) and [ADR-0946](0946-show-scope-derivation-the-test-files-too.md) improved it. The measure could not end: only a change to the owner's words would have made the rules due again. Until then both rules arrive at every action, whatever it touches.

## Decision

1. **`lervo knowledge rules derive` decides a scope again that Lervo took back.** It runs the usual proposal and independent check, and stores a derived or an unsure decision. From then on the resident treats the rule like any other. A call that gives no answer leaves the scope taken back.
2. **The resident still leaves a taken-back scope alone.** Taking a scope back would otherwise last only until its next cycle.
3. **A scope the owner took back stays the owner's decision.** No command derives it again until the text changes. An owner's take-back replaces Lervo's, so the decision is the owner's from then on; Lervo's never replaces the owner's.
4. **A take-back made while a decision is derived stands.** A derivation takes as long as its provider calls. The store takes a derived decision over a take-back only when the derivation began from that very take-back. The command, the resident's cycle, and intake all write through this one check, and the command and intake report `scope_taken_back`.
5. **`lervo knowledge rules show` says who took the scope back**, and names the command when Lervo did.

## Consequences

- A temporary take-back can end without touching the owner's words.
- A new derivation can still miss a place the rule governs. Whoever runs the command compares the new scope with the places the old one missed, and takes it back again when it misses them.

## Verification

- `apps/cli/test/knowledge-rule-scope-placement.test.ts`: a scope Lervo took back is derived by the command and never by the resident's cycle; one the owner took back makes no provider call; a failed call leaves it taken back. The owner's take-back replaces Lervo's and never the reverse. A take-back made while the command or the cycle derives the rule stands.
- `apps/cli/test/knowledge-store-writers.test.ts`: a take-back made while intake derives the same words stands, and intake says so.
- `apps/cli/test/knowledge-rule-scope.test.ts`: `rules show` names who took it back and, for Lervo, the command.
- Not measured yet: the two rules on the installed CLI.
