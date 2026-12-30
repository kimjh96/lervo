# ADR-0733: Place a new owner rule outside the foreground share

Status: `accepted`
Decision date: 2026-12-06
Amended by: [ADR-1140](../maintenance/admission/1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (the worker turn has no call that its owner-turn work shares, so no call of this decision stands outside one)
Amends: [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (the foreground share's spacing), [ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md) (a captured rule's wait), [background convergence admission](../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md)
Amended by: [ADR-0769](0769-place-an-owner-rules-enforcement-outside-the-foreground-share.md)
Related: [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope)

## Context

[ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md) places the scope of a rule recorded through intake in the same store version as the rule. A rule the resident captures from the owner's conversation still waited. Its derivation needs two background calls, a proposal and its check. While a foreground turn runs, [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) admits one background call per 15 minutes across all repositories, and capture had spent it. The resident also allows one provider call per worker turn (`maximumProviderCallsPerTurn: 1`). Capture, the proposal, and the check each took one share call in turn, so a captured rule waited about 30 minutes for its scope, and longer behind held proposals and stale scopes (Orin's review of #1254).

The product owner's decision for pli_af557c32 (Yuna, quoted): "사용자님 규칙은 대부분 대화에서 캡처돼서 들어와요. 그래서 이 경로가 기다리면 근본 해결이 아니에요. 방금 캡처된 소유자 규칙의 범위 판정만은 그 제한과 별도로 바로 돌게 바꿔요." (The owner's rules mostly arrive by capture, so a wait on that path is no root fix. Let the scope derivation of a just-captured owner rule run apart from that limit.) The same decision keeps the provider pause and the one-call limit.

## Decision

### A placement call

A placement call is a scope call for an owner rule text that an applied owner statement marked and that no derivation has decided yet. Applying a statement marks its text when the version that publishes it carries no scope: a rule capture stored, a rule restated in new words, or a rule intake could not place itself. A text whose scope went stale was decided before, and a rule left from before never had a statement applied since, so neither is a placement; both are derived through the share.

- **Outside the share's spacing.** Admission takes it with the purpose `owner_rule_placement`. While a turn runs, it skips the 15-minute spacing and records no share grant, so the share stays as capture left it for the rest of background work. The admission mode is `owner_rule_placement`.
- **What still holds.** It runs one call at a time while a turn runs, as the share does, and two without one. It waits while the provider is paused, and it keeps oldest-waiter fairness, the per-repository slot, delegated budgets, upgrade preemption, and the ten-minute admission expiry.
- **Outside the turn's quantum.** It does not spend the worker turn's one provider call, so it runs in the cycle where capture spent that call.
- **Two calls per text.** One text gets at most two placement calls, ever: the proposal and its check. The host-private attempt record (`.lervo/state/knowledge/rule-scope-attempts.json`) holds the mark and counts the calls made per rule and content hash. A call counts when it answered, failed, threw, or was deferred after it started; a deferral before it started costs nothing. A count survives a cycle that fails before it stores its decisions. A provider that keeps failing therefore cannot turn the exemption into a stream of calls. Later calls for that text take the share like any derivation.
- **First in the cycle.** The scope cycle takes a text being placed before every other due rule, because the owner just stated it, not because of what it says; the other rules keep their usual order. "No rule goes first" ([ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md)) is about meaning, and that still holds.

The resident applies the stored rules before its scope cycle (ADR-0732). A captured rule is therefore placed in the cycle that captures it, unless the provider is paused or another background call is in flight.

### New state

- **Purpose `owner_rule_placement`** in the host admission request. Privacy: a closed code. Failure meaning: none of its own. A refusal is `knowledge_foreground_yield` (another call in flight) or `knowledge_provider_paused`, as for any call.
- **Admission mode `owner_rule_placement`.** It enters the admission observation hash and adds no event field.
- **`placements`** in the attempt record: per rule, the marked `contentHash` and the number of `calls` made outside the share. Privacy: no text, only the rule ID and hash. Failure meaning: an unreadable record reads as empty, so marks are lost and those texts are derived through the share.
- **One writer at a time.** Intake marks texts while the resident's cycle, which holds the record across provider calls, may be running. Every write of the attempt record therefore takes the lock file `.lervo/state/knowledge/rule-scope-attempts.json.lock` and applies only the writer's own changes to what the record holds then. A count applies only to the text it was counted for, so a newer mark for a restated rule stays. The writer reads the store's owner rules inside the lock and drops entries only for rules the store no longer holds. A mark is written only after its rule is published, so a marked rule is always among them (Orin's and Bora's reviews of #1260). A mark that cannot be written does not undo the published rule; that rule is derived through the share.

## Rejected alternatives

- **Raise the share for every background call.** The share keeps team turns from competing with knowledge maintenance. A rule just stated is the one call the owner waits on.
- **Derive the scope within capture's own calls.** That would put the repository map into the capture prompt and its independent check, and couple two judgments that fail apart.
- **No bound per text.** A provider that fails each time would get a call every cycle while turns run.

## Consequences

- Each owner rule text a statement marks costs up to two more background calls beside a running turn, for as long as each call takes.
- A rule an agent records through intake still places its own scope in the foreground (ADR-0732). The resident places what capture stores.

## Verification

- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: with the share spent, a placement proposal and its check are admitted and leave the share unchanged. Another call in flight, or a paused provider, holds them.
- `packages/repository-knowledge-runtime/test/governed-placement-call.test.ts`: a spent turn quantum holds an ordinary call but not a placement call, which asks admission with its purpose.
- `apps/cli/test/knowledge-rule-scope-placement.test.ts`: while a turn runs and the share is spent, a restated rule is placed in `every_reply` in one cycle through the host's real admission. A failing provider gets exactly two placement calls per text, then only ordinary ones. A stale scope and an unmarked rule are not placements, and a newly stated, marked text is. A deferral that never started costs no count, and a cycle that fails keeps its count.
- `apps/cli/test/knowledge-rule-scope-governed-placement.test.ts`: the resident's own cycle, with the turn's call spent, sends a marked rule's proposal and check to admission as placements.
- `apps/cli/test/knowledge-store-writers.test.ts`: an intake that could not place its rule's scope marks the stored text.
