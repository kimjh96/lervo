# ADR-0729: Narrow owner rules to the actions they govern and check the conversation language

Status: `accepted`
Decision date: 2026-12-06
Amends: [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (reach, actions, and dormancy), [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (which rules apply to every action), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (an action or a write is denied while rules it selects are undelivered)
Related: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md)

## Context

[ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) changes where the owner rules for every reply are placed. This decision changes which rules those are. The product owner's direction for pli_e717ff27 (Yuna, quoted): "나머지 규칙: 범위를 다시 나눠서, 해당하는 행동을 할 때만 전달되게 해 주세요." (Rescope the other rules so they arrive only at the actions they cover.)

- **Almost every rule applies to every action.** Scope derivation sets a rule's reach to `repository` when it governs how agents work "anywhere in the repository or in conversation, such as language, collaboration, reviews, release batching, or process". Its only actions are `commit`, `push`, `merge`, and `claim`. A rule about a pull request, a review, a release, or handing work over therefore cannot be narrowed. On 2026-12-06, 18 of the 23 rules in force had no narrower scope, 8,870 characters in all.
- **A derived decision is never revisited.** A rule derived as repository-wide is not derived again until its text changes, so a better instruction alone would change nothing.
- **Narrowed rules can arrive as IDs.** An action answer holds 1,500 characters. A rule that does not fit is named by ID, once, and never sent in full (Bora, review of #1227).
- **Narrowed rules can go dormant.** A rule with a narrower scope goes dormant after 60 days with no matching action, and a dormant rule is delivered as its title. A rule narrowed to a rare action, such as a release, would go dormant (Bora).
- **The conversation language has one place.** The repository policy `.lervo/knowledge/policy.yaml` sets `conversation.language` (pull request #1218, ADR-0726), next to `publication.language`. Lervo reads it for the words it puts in front of an agent. A person writes it from the owner's language rule, so it can fall behind when the owner changes that rule.

## Decision

### Two reaches, and actions for conversation work

Scope derivation chooses one of two reaches for each rule. The `repository` reach is removed.

- **`every_reply`.** The rule governs how the agent writes or proceeds in every reply, whatever it reads, changes, or runs. Examples are the conversation's language, the tone of replies, and carrying work on until it is done. The rule keeps no narrower scope.
- **`narrower`.** The rule governs particular files or particular actions. Paths work as before. The actions are:
  - `edit`: any write.
  - `commit`, `push`, `merge`, `claim`: as before.
  - `pull_request`: `gh pr create` or `gh pr edit`.
  - `review`: `gh pr review`, `gh pr comment`, or `lervo work done` with `--approve` or `--problem`.
  - `release`: `gh pr create` with `--label release` or `-l release`, `gh pr edit` with `--add-label release`, `gh workflow run` of a workflow file named `release-*.yml` or `*-release.yml`, `git tag` naming a new tag, or `gh release create`. Those are how this repository starts a release ([CLI version management](../../../distribution/cli-version-management.md)). Package scripts are not counted: `pnpm release:attestation:prepare` and `release:completion:check` start no release.
  - `assign`: `lervo work assign`, `lervo work ask`, `lervo work return`, or `lervo workspace start`.

  The shell classifier that already finds `commit` and `push` finds the new actions too. It is the same for every provider whose sessions run shell commands.

**Re-deriving old decisions.** A decision made under the old reaches lacks the field `reachScheme: 2`. When such a decision gave no narrower scope, it is due for derivation at once. The 7-day wait does not apply, because the wait spaces out retries of the same judgment, and this is a new one. A proposal held under the old instruction is dropped, as the inputs digest already includes the instruction. A narrower decision made earlier stays.

**No rule goes first.** Re-derivation takes due rules in its usual order; derivation judges meaning, so it cannot know which rule is about language before it judges it. A language rule not yet placed is reported as a mismatch (below).

**An unsure derivation** keeps the scope the rule's text names, as now. When the text names no scope, the rule applies to every action.

**What `every_reply` changes.** Every rule with no narrower scope is in the session block, whether it was placed in `every_reply` or is still unsure. Only rules placed in `every_reply` also ride at the end of each prompt and tool answer ([ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)). The independent check therefore decides which rules end every prompt and tool answer. A proposal of `every_reply` needs the check's agreement. A rule whose check disagreed (`check_disagreed`) stays in the session block and in ADR-0719's delivery, and does not ride with those answers.

### The conversation language is checked, not derived

Lervo reads the conversation language only from `conversation.language` in `.lervo/knowledge/policy.yaml`. Derivation records no second value. Two values could disagree, and a reader would have to choose between them.

- **The check.** When derivation places a rule in `every_reply`, the same proposal states whether the rule fixes the conversation's language, and which one, as a BCP 47 primary tag with a quote from the rule. The independent check confirms it with the reach. A disagreement leaves the language unjudged for that rule.
- **A mismatch.** When a confirmed language differs from the policy's, when the policy names none while a rule fixes one, or when the policy names one and no rule placed in `every_reply` fixes it (so the endings of ADR-0728 carry no language rule), the attention report shows one `conversation_language_mismatch` item (`observed`, non-blocking, `actionOwner: agent`, `requiresUserAction: false`). It names the rule, its language, and the policy's value. An agent then updates the policy in a reviewed change. Lervo never writes the policy itself, and readers keep using the policy's value until it changes.
- **Two rules.** Two confirmed rules that fix different languages produce the same item, naming both.

### Rules at their actions arrive whole

- **One rule.** A narrowed rule is never named in place of its text because of space. When the rules an action selects do not fit the 1,500 characters of an action answer, the answer carries as many as fit, at least one whole rule, and the action is denied.
- **Denied again while rules remain.** Each retry is denied with the next rules for as long as any selected rule is undelivered, and the action runs only once the session holds them all. Today a session is denied at most once per scope, and later calls carry the rules in their context ([delivery, "Before an action"](../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)). Under that rule a second retry would run with a third rule still undelivered. Every denial delivers at least one more whole rule, so the retries end.
- **Two rules.** `rule_5a3a21b0d1523f57de058652` is delivered as 1,070 characters and `rule_3b62d85bafe2540aa3698853` as 357, so a `review` action that selects both fits one answer with 73 characters to spare. A third rule would not fit. It would then come in full with the retried action, never as an ID.

### Writes too

Amended 2026-12-06, in the implementation of this decision (#1234), from the owner's report that agents do not keep the rules (pli_c15a8772).

- **A write is held the same way.** A write is denied again, with the next rules in full, while any `required` or `normal` rule its path scope selects is undelivered, and it runs only once the session holds them all. Before, a write was denied once per path pattern, and rules that did not fit were named by ID.
- **Why.** After the 2026-12-04 scope derivation, the [owner rule scope replay](../../../evidence/quality/owner-rule-scope-replay.md) still counted the ADE craft rule in full 14 times and as an ID 62 times in Eren's ADE sessions. The five ADE rules, about 3,600 characters, need at least three deliveries of 1,500 characters. A single denial per pattern let the write run after the first.
- **No rule is named for space at a write.** A rule a read named by ID, because it did not fit there, counts as not received at the write, which brings it whole. A read still never holds anything.
- **Cost.** One retried write per 1,500 characters of rules not yet received, once per session per text.

### Placed where the rule is written

Amended 2026-12-06 (pli_7ec853f7), from the product owner's report (Yuna, quoted): "a new or changed owner rule waits for the background knowledge resident before it is placed in every_reply, so when it takes effect is unknown. Place it at intake"

- **Why.** Only the resident's scope cycle derived a scope, after the rule was already stored. While a foreground turn runs, the host admits one background provider call per 15 minutes across all repositories ([ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)), and the cycle stops at the first deferred call. After 0.87.0 was installed on 2026-12-06, the cycle derived 3 of the 18 due rules (store versions 594 to 596, 05:21Z to 05:28Z) and then reported `waiting: 15` in every later cycle. A rule an agent recorded for the owner could wait hours to be placed, and nothing said when.
- **Intake places it.** `lervo knowledge instruction intake` derives the scope of the rule it stores, with the same proposal and independent check, through its own foreground provider calls, as it grounds and checks the rule. Both calls use the `background` model route that the resident uses, so a decision is the same derivation wherever it runs. The rule's text and its scope are published in one store version, so no session ever sees the rule unplaced. Intake derives only when the stored text names no scope of its own and has no current decision: a new text, a decision under the old reach, or a stale one. The owner stating the same text again keeps the decision it has, as before.
- **An unsure derivation at intake** is stored as the resident stores one: the rule keeps the scope its text names, is in the session block and in ADR-0719's delivery, and does not ride at the end of each prompt and tool answer. Intake prints the reasons, and the resident derives it again on the usual terms. Intake applies no second standard: a lower bar at intake would let a rule into every reply that the resident would have left out.
- **A call that does not answer** never holds the rule back. The rule is stored without a decision, intake says that its scope is not placed and why, and `lervo knowledge rules show` shows no decision. The resident derives it ahead of every re-derivation. Lervo never reports a scope it did not decide.
- **Captured rules.** The resident stores a captured rule and applies it, then derives scopes in the same cycle, when that cycle is admitted a provider call. Before, the scope stage ran before the apply, so a captured rule waited for at least one more cycle. Capture itself runs in the resident, so its calls still take [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)'s share: while foreground turns run, a captured rule can still wait 15 minutes or more for its scope. This decision does not remove that wait. Until the scope is placed, the rule applies to every action.
- **Rules already stored.** `lervo knowledge rules derive <rule-id> --provider <codex|claude>` runs the same derivation now, in the foreground, and publishes it as the resident would. It derives only a rule the resident would derive now, retry waits included. For any other rule it changes nothing and says why, so it never draws the same judgment again on the same inputs. A decision the store drops because the rule's text changed during the calls is reported as not placed, with exit status 1, never as placed.
- **No rule goes first** still holds for the order of the resident's cycle.
- **Cost.** An intake of a new text makes one or two more provider calls, at most 180 seconds each, while the agent waits for the command.

### Dormancy covers only scopes the owner stated

A rule goes dormant after 60 days with no matching action only when the owner's text states its scope. A derived scope never makes a rule dormant. Those paths and actions are Lervo's reading, as with `scope_gone`. A rule narrowed to `release` therefore stays active however long the repository goes without a release.

## Rejected alternatives

- **Keep the `repository` reach.** All 18 rules would stay in every session start, and nothing would bring them before the actions they govern.
- **Decide reach or language by keywords.** Both are meaning, judged by the derivation in any language and confirmed by the independent check.

## Consequences

- **Rescoped rules.** Rules about pull requests, reviews, releases, and handing work over arrive whole before those actions, not at every session start.
- **Derivation.** Re-deriving the old decisions costs one provider call per full cycle, and a rule that needs a check takes two cycles, so about 36 cycles for 18 rules. Until a rule is placed, it rides in the block and in ADR-0719's delivery, but not at the end of each prompt and tool answer.
- **Placement at intake.** A rule recorded through intake is placed when the command returns. A captured one is placed in the resident cycle that stores it only when that cycle is admitted a provider call, and otherwise waits for the next admitted call. An old decision is re-derived by the resident, or at once with `lervo knowledge rules derive`.

## Verification

- **Actions.**
  - `packages/adapter-contract/test/shell-actions.test.ts`: each command listed for the new actions is found. `gh pr edit --add-label release`, `gh pr create --label release`, and `gh pr create -l release` are `release` as well as `pull_request`. Look-alikes are not found: `gh pr view`, `lervo work done` without a verdict, `git tag -l`, `pnpm release:attestation:prepare`, `pnpm release:completion:check`.
  - `packages/repository-knowledge` delivery tests: three rules narrowed to `review`, together over 1,500 characters. The first `lervo work done --approve` is denied with two in full, the second is denied with the third, and the third runs. No rule is ever named in place of its text.
- **Derivation.**
  - `packages/repository-knowledge` derivation tests: `every_reply` and the language a rule fixes need an agreeing check.
  - A decision without `reachScheme: 2` and with no narrower scope is due at once, a narrower one is not, and a held scheme-1 proposal is dropped.
  - A rule narrowed by derivation is never made dormant, and one whose text states its scope is.
  - Five rules narrowed to one path, about 3,600 characters, hold a write until all five arrived whole, and a rule a read named comes whole with the write (`packages/repository-knowledge` delivery tests).
  - `packages/repository-knowledge-runtime` placement tests: an owner write with a decision for its text publishes the text and the decision in one version; a decision for another text is left out; a rule whose text names its scope is never derived; a restatement of a decided text makes no call; an unanswered call stores the rule without a decision.
  - `apps/cli` intake tests: intake prints the placement and stores the rule placed in `every_reply` without a resident cycle; an unsure derivation prints its reasons. `lervo knowledge rules derive` places a rule due under the old reach and changes nothing for a rule that is not due.
  - The resident applies a captured rule before its scope cycle (`packages/repository-knowledge-runtime` owner-turn work test). With every call deferred, the applied rule is stored with no decision and the cycle reports it as waiting (`apps/cli` placement test).
  - `lervo knowledge rules derive` on a rule whose text changes during its check exits 1 with `not_placed` (`rule_changed`), and the store holds no decision (`apps/cli` placement test).
  - The apply is measured as `owner_turns/owner_rules` (`packages/repository-knowledge-runtime` upgrade-yield test).
  - `conversation_language_mismatch` appears when a confirmed rule's language differs from `conversation.language`, when the policy names none, when the policy names one that no `every_reply` rule fixes, or when two rules differ. It clears when they agree, and nothing but the policy is ever read as the language.
