# ADR-0729: Narrow owner rules to the actions they govern and check the conversation language

Status: `accepted`
Decision date: 2026-12-06
Amends: [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (reach, actions, and dormancy), [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (which rules apply to every action), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (an action or a write is denied while rules it selects are undelivered)
Amended by: [ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md) (a rule's scope is placed where the rule is written, not only by the resident)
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

**No rule goes first.** The resident's re-derivation takes due rules in its usual order; derivation judges meaning, so it cannot know which rule is about language before it judges it. A language rule not yet placed is reported as a mismatch (below). A rule recorded through intake does not wait for that order: [ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md) places its scope where the rule is written.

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

### The derivation sees where work lives

Amended 2026-12-06, from pli_5e537fe5: on 0.88.0, nine owner rules stayed `unsure` for `low_confidence` after derivation.

- **The cause.** The proposal named each rule's paths from a map with no information about what an area holds. The map gave each workspace package its manifest's `description`, and only 2 of 77 areas had one. A rule about a mechanism, such as the terminal hooks or where the knowledge store lives, could be placed only by guessing packages from directory names. Asked why it was not sure, the proposal said so for 7 of the 9 rules, for example: "The repository map does not show which package holds the hooks or the retrieval-mode fallback, so the CLI, context, adapter and hook-configuration entries are informed guesses." The instruction made it worse. It told the proposal to cover the rest of an area when the governed part cannot be told apart by path, and then to lower confidence when "an entry is a guess". The cover it asked for read as a guess.
- **Two more gaps.** The instruction defined `edit` as any write but never said when a rule governs it. A rule with a clause that constrains a change anywhere, such as "nothing new may depend on a path under ~/orca", got paths it could not bound. A rule about an act with no action of its own, such as waiting on a pull request's checks, got actions the proposal called approximations. The check knew neither the actions' meanings nor the map's files.
- **Files in the map.** Each area lists the tracked files it holds itself, relative to its path. Tests, a narrower area's files, and the documents the map lists with their titles are left out. File lists share 120,000 characters. When they do not fit, each area gets the same share, and an area that needs less gives the rest to the others. An area cut to its share keeps files spread evenly over its path order and counts the rest in `filesOmitted`. On `main` at `684a518b3`, the map is about 198,000 characters, and 6 of 77 areas are cut.
- **Confidence.** Confidence stays a judgment of meaning, and the code still accepts only `high`. An entry follows from the rule when the map shows the work there, or when it is the rest of an area covered whole. A scope is not less certain for being wide. Whether it is too wide or too narrow is the check's judgment (`includes_ungoverned_work`, `misses_governed_work`).
- **Actions.** A rule governs `edit` when a clause constrains a change wherever it is made. A rule narrowed to `edit` arrives at a prompt, a read, or a write, never at the session's start or at the other actions, so a rule that also governs those acts lists them too (Bora's review of #1290). A rule about an act with no action of its own governs the actions that start that act. The proposal and the check read the same map description and action meanings.
- **Re-deriving the unsure rules.** A decision now records `mapScheme: 2`. An unsure decision without it is due at once (`map_scheme`), without the 7-day wait, for the reason given for the old reach above: the map changed what the derivation can see, so this is a new judgment. A derived decision stays.
- **Rejected: lower the bar.** Accepting `medium`, or deriving without the confidence fault, would accept guesses. The proposal was unsure because it lacked information, and the map now gives it.

### Dormancy covers only scopes the owner stated

A rule goes dormant after 60 days with no matching action only when the owner's text states its scope. A derived scope never makes a rule dormant. Those paths and actions are Lervo's reading, as with `scope_gone`. A rule narrowed to `release` therefore stays active however long the repository goes without a release.

## Rejected alternatives

- **Keep the `repository` reach.** All 18 rules would stay in every session start, and nothing would bring them before the actions they govern.
- **Decide reach or language by keywords.** Both are meaning, judged by the derivation in any language and confirmed by the independent check.

## Consequences

- **Rescoped rules.** Rules about pull requests, reviews, releases, and handing work over arrive whole before those actions, not at every session start.
- **Derivation.** Re-deriving the old decisions costs one provider call per full cycle, and a rule that needs a check takes two cycles, so about 36 cycles for 18 rules. Until a rule is placed, it rides in the block and in ADR-0719's delivery, but not at the end of each prompt and tool answer.

## Verification

- **Actions.**
  - `packages/adapter-contract/test/shell-actions.test.ts`: each command listed for the new actions is found. `gh pr edit --add-label release`, `gh pr create --label release`, and `gh pr create -l release` are `release` as well as `pull_request`. Look-alikes are not found: `gh pr view`, `lervo work done` without a verdict, `git tag -l`, `pnpm release:attestation:prepare`, `pnpm release:completion:check`.
  - `packages/repository-knowledge` delivery tests: three rules narrowed to `review`, together over 1,500 characters. The first `lervo work done --approve` is denied with two in full, the second is denied with the third, and the third runs. No rule is ever named in place of its text.
- **Derivation.**
  - `packages/repository-knowledge` derivation tests: `every_reply` and the language a rule fixes need an agreeing check.
  - A decision without `reachScheme: 2` and with no narrower scope is due at once, a narrower one is not, and a held scheme-1 proposal is dropped.
  - A rule narrowed by derivation is never made dormant, and one whose text states its scope is.
  - `packages/repository-knowledge-runtime/test/knowledge-rule-scope-map.test.ts`: the map names each area's own files without tests or listed documents, and a large area never hides a small one when the lists exceed the budget. The derivation tests check that the check reads the same map description and action meanings as the proposal, and that an unsure decision without `mapScheme: 2` is due at once while a derived one stays.
  - [Owner rule scope replay](../../../evidence/quality/owner-rule-scope-replay.md), "Rules unsure for low confidence": the nine rules derived before and after, with each rule's reason from the proposal and the check.
  - Five rules narrowed to one path, about 3,600 characters, hold a write until all five arrived whole, and a rule a read named comes whole with the write (`packages/repository-knowledge` delivery tests).
  - `conversation_language_mismatch` appears when a confirmed rule's language differs from `conversation.language`, when the policy names none, when the policy names one that no `every_reply` rule fixes, or when two rules differ. It clears when they agree, and nothing but the policy is ever read as the language.
