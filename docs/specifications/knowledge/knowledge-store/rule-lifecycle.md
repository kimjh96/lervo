# Rule lifecycle

Status: `active`
As of: 2026-12-06

This page defines how an owner rule in [the knowledge store](../knowledge-store.md) enters, is used, and is consolidated, for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md#rule-lifecycle). [Events](events.md#rule-lifecycle) records each transition, and [delivery](delivery.md) decides when a rule reaches an agent. Until the store migration applies to a repository, [durable instruction intake](../../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md) applies there. A generated rule is deleted there only when a newer rule declares that it replaces it and names its rule ID. A listed rule the newer rule does not name stays, and the learned notice reports it as kept. In the store, such a held rule goes to [the conflict check](#evidence-a-decision-needs) instead ([ADR-0782](../../../decisions/knowledge/store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md)).

## Who decides

The owner decided on 2026-11-30 that rules run without waiting for the owner, following [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md). Lervo makes every lifecycle decision on this page: sorting, weight, merging, dormancy, superseding, and retiring. Each decision:

- rests on evidence: the sentences the conflict check matched, delivery and use counts, violation counts, or a newer owner statement;
- is a versioned store write, so it can be undone without retyping any text;
- is told to the owner after the fact in one line with its undo, such as "Merged 2 rules into 1 · undo: `lervo knowledge rules restore <rule-id>`."

Nothing waits for the owner. The owner changes any decision by saying so; that statement is evidence like any other.

### Evidence a decision needs

- **No list alone.** A classifier's list of rules a statement replaces never decides anything; issue #830 deleted three unrelated rules that way. Superseding, merging, and retiring for a reason other than a missing scope each need the conflict check.
- **The conflict check.** It runs independently for each pair of rules, with the two rules' full text, and returns whether they share a scope and whether they contradict, repeat, or are unrelated, with the sentences that show it. Its verdict and the digests of those sentences are the transition's evidence. It runs for every pair a decision would change, a rule kept in the owner's own words included.
- **The later statement.** A newer owner statement supersedes an older rule only when capture sorted it as a standing rule and the conflict check found the two share a scope and contradict. A passing remark, a task instruction, or a decision never supersedes a rule. Owner words never carry a rule ID, so the rules the classifier lists as replaced and the newer rule does not name or amend (`heldReplacementPaths`) are each checked against the newer rule before the statement is stored ([ADR-0782](../../../decisions/knowledge/store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md)):
  - The check sees the two texts as `older` and `newer`, without frontmatter, so no rule ID reaches the model. Each cited sentence must be in the text of the rule it names, compared after whitespace is normalized, and both rules must be cited.
  - A verified contradiction supersedes the held rule as `newer_statement`; a verified repeat supersedes it as `merged`. Each is written in the store version that stores the newer rule, `by: lervo`, with `supersededBy` the newer rule and `evidenceRefs` the check's reference and the digests of the cited sentences. The store applies it only while the held rule's text still has the hash the check read; a rule changed in between stays in force.
  - Any other answer keeps the held rule in force with a named reason: `unrelated`, `scope_not_shared`, `citation_unverified` (a sentence in neither text, or only one rule cited), `check_failed` (no answer, or one out of contract), or `rule_absent` (the store no longer has it, and nothing is asked). Intake adds `check_deferred` and `check_not_run` when no check could run, and `rule_changed` when the store refused the supersession because the text changed.
  - The newer rule's profile, in the same version, records each held rule left in force with its reason as `heldKept`. Capture and intake carry the check's reasons to the apply on the candidate (`checkedKept`), and the writer settles the list: `rule_changed` for a supersession the hash guard refused, `check_not_run` for a held rule nothing judged. A held rule another write already superseded or retired is out of force and not listed. Each statement replaces the list; one that holds nothing removes it. The learned notice names each kept rule with its reason, and `lervo knowledge rules show` prints it under `Related rules` (ADR-0782, amendment).
  - The store refuses a supersession by Lervo with no evidence, so neither a candidate nor a writer can supersede a rule without the check's references. Two owner writes to the same rule item are a store conflict instead, and the later one in the writer's receipt order is in effect ([writes and conflicts](../knowledge-store.md#writes-and-conflicts)).
- **Undo.** Every transition is a version. `lervo knowledge rules restore <rule-id>` returns a rule to its state and text before the transition, without retyping it. A restore is recorded as Lervo's (`by: lervo`) and needs `--evidence`, such as the digest of the owner turn that asked for it. It is recorded as the owner's only when a person at an interactive terminal, with both stdin and stdout attached, answers `yes` to its confirmation. No environment variable decides this, and no flag skips the question. Without a terminal and without evidence, it is refused and nothing changes. A terminal is not proof of a person: an agent can open a pseudo-terminal, for example with `script` or `expect`, and type `yes`. The confirmation stops a restore by mistake or by script, not a deliberate one.

### How the owner is told

Each transition produces one notice line with its undo. It reaches the owner through:

1. the [learned notice](../../../decisions/execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) at the start of the owner's next session;
2. the ADE's bottom notice, when the ADE is open.

`knowledge.notice.recorded` records whether each line was shown, and on which channel. A line not shown within 24 hours goes into the next session-start delivery of the conversation's lead, who tells the owner. Its notice record then names that channel. A line that reached no channel stays recorded as `unseen`, so a missing notice is a fact in the store, not a silence.

## Sorting at intake

Capture sorts each owner statement into one of three kinds before anything is stored:

- A standing rule governs later work, such as "the header never covers a part." It enters the lifecycle below.
- A task instruction governs only the current work. It becomes a completion criterion of that work's plan item, never a rule.
- A decision settles a choice, such as "we take option A." It is kept as a decision record and is never delivered as a rule. Decisions a product owner makes under the owner's delegation are recorded as decisions with the delegating rule named, apart from the owner's own rules. axli holds 21 such decisions.

A statement that says the same thing as an active rule is merged into that rule: the rule keeps its meaning, and the statement is added to its sources. When capture is unsure whether a statement is a standing rule, it stores the rule with weight `reference`, so it is found when asked for and never pushed into a turn. Its use decides whether it rises.

## Weight and scope

Every active rule has a weight and a scope.

- `required`: breaking it makes the result wrong. A check or a completion criterion enforces it, through the acknowledgement gate of [delivery](delivery.md#enforcement-points).
- `normal`: delivered just before an action its scope matches.
- `reference`: delivered only when an agent asks, through `lervo knowledge rules show` or a query.

A rule starts as `normal`, or `required` when the owner's statement itself makes it mandatory, or `reference` when capture is unsure. Each weight change is told after the fact with its undo.

- Lervo raises a `normal` rule to `required` only on violation evidence: three `knowledge.rule.violation_observed` events in 30 days, each naming its check result, review finding, or owner turn. A turn the turn judge held counts once its independent check confirmed the violation, and only after the same agent broke the rule in three turns within a day ([ADR-0744](../../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md)). Each such turn is recorded with source `check_failed` and a digest of the turn key and its first violation, so every turn is its own evidence.
- A `required` rule that Lervo raised returns to `normal` after 30 days without a violation (reason `violations_stopped`), naming the raise as its evidence. The resident cycle of ADR-0744 makes both changes on the host that applies owner rules. A rule the owner weighted otherwise is not raised, and one the owner restated is not returned; the cycle's result names each rule it left and why. A `required` rule holds an agent only at the acknowledgement gate, which is a backstop under AGENTS.md invariant 10, not an admission gate. A raise that holds work by mistake is therefore bounded and undone.
- Lowering a weight because a rule is not used waits for the use measurement (see [Measurement](#measurement)).

Scope names paths, roles, phases (`design`, `implementation`, `review`), and actions (`edit`, `commit`, `push`, `merge`, `claim`, `pull_request`, `review`, `release`, `assign`). Delivery selects by scope, so an action receives the rules for that action only. A rule with no narrower scope applies to every action and is delivered once per session. Derivation also places some of those rules in `every_reply`; those end each prompt and tool answer ([ADR-0728](../../../decisions/knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)).

### Deriving scope

Capture and intake ground a rule's text, not where it applies. Until 2026-12-04 every rule they stored therefore had no narrower scope. All 22 rules in force were repository-wide, so a rule about the ADE reached an agent editing the ADE as an ID line far more often than as text. In 7 of Eren's sessions, the ADE craft rule came as text 5 times and as an ID 102 times. Lervo now derives each rule's scope from its words.

- **One derivation, placed where the rule is written.** Every rule that is `active` or `dormant`, whose text names no scope of its own, and that has no derivation for its current text is derived by the same proposal, check, and decision, wherever it runs ([ADR-0732](../../../decisions/knowledge/store/0732-place-an-owner-rules-scope-where-the-rule-is-written.md)). An owner's stated scope is never replaced.
  - **Intake.** `lervo knowledge instruction intake` derives the rule it stores with its own foreground provider calls, at the `background` model route the resident uses, and publishes the rule's text and scope in one store version. It never waits on the resident. An unsure decision is stored as the resident stores one. A call that gives no answer leaves the rule stored with no decision, intake says so, and the resident derives it.
  - **Capture.** The resident applies the rules capture and intake stored before its scope cycle. A rule text the applied statement marked, which no derivation has decided, goes first in that cycle, and its proposal and check are admitted outside the foreground share's spacing and the worker turn's one call, at most two calls per text ([ADR-0733](../../../decisions/knowledge/store/0733-place-a-new-owner-rule-outside-the-foreground-share.md)). A captured rule is therefore placed in the cycle that captures it, unless the provider is paused or another background call is in flight. Until then it applies to every action.
  - **Rules already stored.** The resident's cycle derives each rule stored before derivation existed or decided under the old reach. `lervo knowledge rules derive <rule-id> --provider <codex|claude>` derives one now in the foreground, but only a rule the cycle would derive now, retry waits included; for any other rule it changes nothing and says why.
- **Inputs.** The rule's text without its frontmatter, and a map of the repository: its top-level directories and workspace packages, each package with its name and description, and the titles of the documents under `docs/specifications/`, `docs/foundation/`, `docs/product/`, and `docs/architecture/`. Each area also lists the tracked files it holds itself, relative to its path, tests included, without a narrower area's files or the documents listed with their titles. Tests are listed because a rule can govern them, and a scope left out more of the governed tests while the map hid them ([ADR-0946](../../../decisions/knowledge/store/call-acts/0946-show-scope-derivation-the-test-files-too.md)). Owner rules name parts of the product, not files, and few manifests describe their package, so these file names are how the derivation finds where a mechanism lives. Tests share 120,000 characters and all other files another 120,000, so many tests never make another file's name coarser. While a budget does not hold its lists, the area with the longest list names its files more coarsely, by the first 3, 2, or 1 dash-separated parts of their names, then by directory, then as the whole area. An entry for several files is a glob such as `src/terminal-rule-*`, and the area is marked `filesGrouped`. Every file of an area matches one of its entries. A glob that names only part of a group can miss files no session saw, so the proposal covers a group whole and the check disagrees with one that does not. No file content is sent ([ADR-0739](../../../decisions/knowledge/store/0739-show-scope-derivation-where-each-areas-work-lives.md)).
- **Proposal.** A no-capability session with no tools proposes one of two reaches ([ADR-0729](../../../decisions/knowledge/store/0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md)). `every_reply` means the rule governs how the agent writes or proceeds in every reply, whatever it reads, changes, or runs, such as the conversation's language, the tone of replies, or carrying work on until it is done; the rule keeps no narrower scope. `narrower` means globs that cover every file whose change the rule governs, its source, tests, and specifying documents included, or the actions it governs, never both. The actions are:
  - `edit`: any write.
  - `commit`, `push`, `merge`, `claim`: the Git and `gh` commands and the Lervo claim.
  - `pull_request`: `gh pr create` or `gh pr edit`.
  - `review`: `gh pr review`, `gh pr comment`, or `lervo work done` with `--approve` or `--problem`.
  - `release`: `gh pr create` with `--label release` or `-l release`, `gh pr edit` with `--add-label release`, `gh workflow run` of a workflow file named `release-*.yml` or `*-release.yml`, `git tag` naming a new tag, or `gh release create`. Package scripts such as `pnpm release:completion:check` start no release.
  - `assign`: `lervo work assign`, `lervo work ask`, `lervo work return`, or `lervo workspace start`.

  A rule governs `edit` when a clause of it constrains a change wherever it is made, such as forbidding a kind of dependency anywhere in the repository. A rule narrowed to `edit` arrives at each write, never at a read, at the session's start, or at the other actions, so a rule that also governs those acts lists them too. A rule that governs whether, when, or how often an act happens also governs `assign`, because an agent decides that act for another one when it hands the work over ([ADR-0856](../../../decisions/knowledge/store/call-acts/0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md)). A rule about an act with no action of its own, such as waiting on a pull request's checks, governs the actions that start that act. The check reads the same action meanings and the same map. It is also told what the proposal was told to do: a scope of paths names no action, and its paths include the tests and specifying documents of the governed work. Both sessions judge each clause of a rule on its own: a narrow word in one clause never excludes an area another clause governs.

  The shell classifier finds them the same for every provider whose sessions run shell commands; one statement can run two, as a pull request opened with the `release` label does. For `every_reply`, the proposal also states the conversation language the rule fixes, as a BCP 47 primary subtag with a quote, or none. Independently of reach, it lists up to 8 documents the rule names or tells agents to follow. Each entry carries a quote copied from the rule's text.

- **Check.** A second, independent session judges the proposal against the same rule and map. Every proposal needs its agreement, `every_reply` included: the check decides which rules end each prompt and tool answer. The resident gives a full cycle's owner-turn work one provider call, and background calls wait while foreground work runs, so a proposal and its check rarely share a cycle. A proposal whose check could not run is held in the host-private attempt record, for the rule's text and the derivation's inputs it was made on. The next cycle with a call runs only its check, ahead of any other rule. A rule that needs a check therefore takes two calls across two cycles, and no call is spent twice. A held proposal is dropped once the rule's text or the inputs change.
- **Decision.** The code accepts a proposal only when all of these hold: its confidence is `high` (the rule's meaning settles which work it governs, and each entry is where the map shows that work, or the rest of an area covered whole; an area the rule's words neither clearly cover nor clearly exclude is covered whole and does not lower it, and only an area the rule plainly does not govern is left out, [ADR-0891](../../../decisions/knowledge/store/call-acts/0891-doubt-about-a-further-area-leaves-a-rule-its-scope.md)), each quote appears in the rule's text, each glob matches at least one tracked file without matching all of them, each document is one the map offered, and the check agrees. A check that finds a scope of paths incomplete names the missing globs in `missedPaths`, each with a quote. They are added when the completed scope passes these same tests; when the check names none, or also disputes the scope for another reason, the rule is `unsure` (ADR-0891). A check that disputes only the documents keeps the scope without them, since documents are independent of where a rule applies. A check that disputes only the language keeps the reach and leaves the language unjudged. Anything else is `unsure`.
- **Unsure.** The rule keeps the scope its text names: every action when it names none. Such a rule is in the session block and in [ADR-0719](../../../decisions/knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)'s delivery, but does not end each prompt and tool answer; only a rule placed in `every_reply` does. The profile records `unsure` with its reasons, and `lervo knowledge rules show` and the learned notice print them. A call that the provider deferred stores nothing and waits for the next cycle.
- **Retrying.** How an unsure rule is derived again depends on why it was unsure.
  - A call that failed in passing (`check_unavailable`, `response_invalid`) is tried again after 7 days.
  - A judgment (`low_confidence`, `check_disagreed`, and the faults of a proposal) is derived again only when its inputs change, and no sooner than 7 days after its last attempt. Its inputs are the rule's text, either instruction, and the repository map. The map's files and documents change most days, so the wait keeps a judgment from being drawn again on each change. For the same reason, a held proposal is dropped when a commit adds or removes a file before its check runs. The profile and a host-private attempt record (`.lervo/state/knowledge/rule-scope-attempts.json`) keep the digest of those inputs. Drawing again on the same inputs would wear the independent check down until both sessions said yes.
- **Staleness.** Each cycle checks each derived scope against the files Git tracks. A glob that matches nothing, or a document that is gone, makes the scope stale. The rule is derived again first, and until that succeeds it falls back to the scope its text names, as `unsure` with `scope_paths_gone`, so a moved application never takes a rule out of every delivery. A derived scope going stale never retires a rule with `scope_gone`: those paths were Lervo's reading, not the owner's words.
- **Decisions on the old map.** An unsure decision made on a map that listed no area's files lacks `mapScheme: 2`. It is due at once (`map_scheme`), after decisions under the old reach and ahead of retries, without the 7-day wait: the map now shows where work lives, so this is a new judgment, not a retry of the same one. A derived decision made on the old map stays. Every decision records `mapScheme: 2`, so a re-derivation that stays unsure waits for new inputs again.
- **Decisions under the old reach.** A decision made before ADR-0729 lacks `reachScheme: 2`. When it left the rule with no narrower scope, the rule is due at once (`reach_scheme`), ahead of retries and without the 7-day wait, because that wait spaces out retries of the same judgment and this is a new one. A narrower decision made earlier stays, and so does a taken-back one. A proposal held under the old instruction is dropped, because the inputs digest includes the instruction. No rule goes first: derivation judges meaning, so it cannot know which rule is about language before it judges it.
- **Decisions under the old meaning of actions.** A derived decision that names actions and lacks `actionScheme: 2` was read when `edit` also arrived at reads and `assign` meant only the hand-over. It is due at once (`action_scheme`), after unsure decisions on the old map and ahead of retries, without the 7-day wait, because this is a new judgment ([ADR-0856](../../../decisions/knowledge/store/call-acts/0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md)). A path scope, an unsure decision, and a taken-back one stay. Every decision records `actionScheme: 2`.
- **Roles and phases.** A derivation names none, because no delivery knows an agent's role or phase yet, and an unknown one never excludes a rule.

The decision is a new version of the rule's `rule_profile` item: the scope, the `documents`, and a `scopeDerivation` record with the outcome, the reasons, `reachScheme: 2`, `mapScheme: 2`, `actionScheme: 2`, the `reach` of a derived decision, each entry's quote, the digests of both responses, and the time. A confirmed conversation language is the ground `language:<tag>` with its quote. It is evidence for the conversation language check, never a language Lervo reads: readers take the language only from `conversation.language` in `.lervo/knowledge/policy.yaml` (ADR-0729). The version is the evidence; no event type is added, so readers already released read it. The rule's text and ID never change. One resident cycle derives at most 4 rules and publishes them in one version, so a session acknowledges one change per cycle, not one per rule. A decision with the same scope, documents, outcome, reasons, reach scheme, map scheme, action scheme, reach, and language as the profile holds publishes nothing, so a retry that changes nothing asks no session to acknowledge again.

`lervo knowledge rules restore <rule-id> --scope` takes a derived scope back, as the owner or as Lervo on the same terms as a restore. The rule then applies where its text says, and its current text is not derived again. `lervo knowledge rules show` prints the scope, whether the rule is placed in `every_reply`, the documents, how the scope was decided with each quote, and this undo. A new text, from the owner or from a migration, drops the derivation and is derived again. The owner stating the same text again keeps it. [A replay of recorded sessions](../../../evidence/quality/owner-rule-scope-replay.md) measures the effect: ID-only lines fell by 60% in Eren's ADE sessions and by 72% in sessions outside the ADE.

## States

Each state is a field of the rule item in the store. A state change is a store write, so it gets a version, and a transition always leaves an event.

- **`active`.** Required fields: `ruleId`, `text`, `sources`, `weight`, `scope`, `activatedAt`. It enters when the owner states it, when a dormant rule is needed again, or when a superseded or retired rule is restored. It leaves when it goes dormant, is superseded, or is retired. It is delivered by weight and scope and listed in `lervo knowledge rules show`.
- **`dormant`.** Required fields: `ruleId`, `dormantSince`, `dormantBecause` (`scope_unmatched`, `imported`, or, once enabled, `unused`). It enters when its scope, as the owner's text states it, matched no action for 60 days, or was imported from another repository or from provider memory. A scope Lervo derived never makes a rule dormant: those paths and actions are Lervo's reading, as with `scope_gone`, so a rule narrowed to `release` stays active however long the repository goes without a release (ADR-0729). It returns to `active`, with its text unchanged, when an action's scope matches it, the delivery offers its title line, and the agent reads or names it; or when the owner names it. It is not pushed into turns. The after-the-fact notice names it, and `lervo knowledge rules show --dormant` lists it.
- **`superseded`.** Required fields: `ruleId`, `supersededBy`, and `evidence` (`newer_statement`, `conflict_check`, or `merged`, with the digests of the matched sentences). It enters when a newer owner statement contradicts it, when the conflict check matches it with evidence, or when a merge combines it into another rule. It returns to `active` when restored; the successor keeps its own state. The after-the-fact notice names it with its undo. It is never delivered.
- **`retired`.** Required fields: `ruleId`, `retiredBecause` (`owner_said` or `scope_gone`), and `evidenceRefs`. It enters when the owner says to drop it, or when every path its text's scope names is gone from the repository. Paths Lervo derived never count ([Deriving scope](#deriving-scope)). Only the owner retires a rule with `owner_said`; a change by Lervo with that reason is refused (`owner_words_required`), whatever its evidence. The caller states `by` itself, so a command that changes a rule's state passes `by: owner` only after it has confirmed the owner's words, as `lervo knowledge instruction retire` does: quotes found in messages the owner sent in the app and an agreeing independent check, or a person's yes at an interactive terminal. It never takes `owner` from its request. It returns, with its text unchanged, when restored. The after-the-fact notice names it with its undo, and `--retired` lists it.

A `required` rule never goes dormant by itself. No transition deletes a rule's text: a dormant, superseded, or retired rule stays in store history and comes back with `lervo knowledge rules restore <rule-id>`. A Lervo-derived write never changes an owner rule's text; it changes only state, weight, and scope.

### Where the lifecycle is stored

Each owner rule has one `rule_profile` item in the store, `profile_<the rule's digest>`, holding its state, weight, scope, and why it last changed, with the content hash of the rule text it was decided on. A change is a new version of that item, so it never touches the rule's text. `knowledge.rule.state_changed` or `knowledge.rule.weight_changed` names that version and the change's evidence and is recorded in the same transaction as the version, so neither exists without the other. Retrying a change that is complete writes nothing and returns its event. A profile version left without its event, by a write that stopped in between, gets that event exactly once when the same change is retried.

Until a rule has a profile, its state, weight, and scope are what its frontmatter says. Delivery reads the profile over the frontmatter while the rule's text is the one the profile was decided on.

When the owner rewrites a rule, the rewrite is the owner stating it again, and the owner can change any decision by saying so. The owner writer publishes the new text, the profile it gives the rule, and the events of what it changed in one version:

- The new text's state, scope, and weight apply. A dormant, superseded, or retired rule the owner rewrites is active and delivered again, unless the text names another state.
- A weight Lervo raised on violations stays only while the new text names no weight of its own.
- A changed state records `knowledge.rule.state_changed`, and a changed weight `knowledge.rule.weight_changed`, each with `by: owner` and `reason: stated`. A rule the store did not hold records `fromState: null`.
- A rule the statement declares and names as replaced becomes `superseded` in the same version, with `reason: newer_statement`. Its text stays in the store.

Text a profile was not decided on therefore changed without the owner: a migration import, formatting, or a Lervo write. That change moves only the profile's `basedOn` and the scope the text names, and drops a scope derivation decided on the earlier text ([Deriving scope](#deriving-scope)). The state and the weight stay, a weight Lervo raised included, so a dormant rule stays dormant.

Each evidence reference counts once. A raise to `required` names three distinct `knowledge.rule.violation_observed` events of that rule from the last 30 days, and the store checks each before the change.

`lervo knowledge rules restore <rule-id>` returns a rule to `active`, with its text unchanged. From the owner's own terminal it is recorded as `by: owner`. From an agent session (a Lervo agent or conversation, or a provider session), it is recorded as `by: lervo` and needs `--evidence <evt_…|sha256:…>`, such as the digest of the owner turn that asked for it, so an agent's action is never recorded as the owner's.

While a repository holds its own rules, their lifecycle is not stored, and a change is refused with that reason. A restore to the repository writes each rule's current state, weight, and dormancy reason into its frontmatter, so it is delivered as the store delivered it ([migration](migration.md), "Rollback").

The `rule_profile` item kind is part of event schema 20 ([events](events.md)), the only schema the store writes at. Schema 19, as 0.76.0 shipped it, refuses it, and a 0.76.0 reader blocks the writer from activating 20. A profile version leaves the rule-set digest, the hash of the owner rules' text, unchanged.

The acknowledgement gate compares a delivery-set digest instead: the digest of the owner rules and their profiles. A rule going dormant, being retired, or changing weight then asks a session to acknowledge again. The rule-set digest keeps its meaning, the hash of the owner rules' text, because released readers read it. Product owner decision, 2026-12-01, on Orin's review.

## Measurement

Each rule records, per session and in total:

- how often it was delivered (`selected` and `loaded`);
- how often a session proved it was used, through an acknowledgement or an action rationale that names it;
- how often it was broken: a check it backs failed, a review finding cites it, or the owner corrected work by restating it.

These counts stay separate, as invariant 3 requires, and none is inferred from another. The used share is `used` over `loaded`, reported per rule, per repository, and per adapter; `used` counts only named evidence. A low share means delivery selects badly, and the next change fixes selection rather than adding rules.

Agents follow many rules without naming them, such as "answer in Korean", so a kept rule can count zero uses. Dormancy and lowered weight for an unused rule therefore stay off until Lervo measures how often a followed rule is also cited, per adapter, and the citation rate makes zero uses meaningful. Until then a rule goes dormant only when its scope stops matching.

## Consolidation

Lervo applies these on evidence and tells the owner after the fact:

- **Merging** combines rules the conflict check finds saying the same thing. The merged rule lists every source rule, and each source becomes `superseded` with reason `merged`. A statement merged into an existing rule at intake changes no state; it adds a source. A held rule the conflict check finds the newer statement repeats is superseded with reason `merged` in the statement's version ([ADR-0782](../../../decisions/knowledge/store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md)). The same version appends it to the newer rule's sources: `mergedFrom` on its profile, oldest merge first, at most 64. The sources stay when the owner restates the rule with new text, and when a source is restored: the list is the merge history. `lervo knowledge rules show` prints as `Merged from` only the sources still superseded by this rule.
- **Dormancy** follows the states above.
- **Superseding and retiring** follow the states above, each with its evidence.

## Carrying rules across repositories

A repository that is created from, or moved from, another one imports the other repository's active rules as `dormant` with `dormantBecause: imported`. Each one returns when an action's scope matches it and the agent uses it, so only the rules the new repository needs come back. The rules of axli's predecessor, lab-1, never reached axli. Feedback that sits in a provider's private memory, such as Claude's, is imported the same way. Lervo never writes rules into provider memory.

## Agent memory

An agent's memory follows the same principle: it keeps what later work needs and nothing that only fills context. [Agent memory](agent-memory.md) sets its directions, and [ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (proposed) sets how entries are written, delivered, measured, and raised to the team.

- It keeps results, decisions, feedback, and commitments, each once, keyed by subject. A repeat merges into the existing entry.
- The per-turn conversation notes of ADR-0648 are removed. The knowledge resident captures an entry from the agent's turn only when the turn produced one.
- It is delivered like a rule: before an action its scope matches, once per session, within the same budget.
- Its dormancy, superseding, restore, and retirement follow this page's decisions. Dormancy for an unused entry waits for the same citation measurement as for rules.

## The 2026-11-30 knowledge review

The lifecycle implements six findings of the review of what agents know:

1. A decision or correction the owner gives an agent becomes expertise that agent recalls in later work, as a decision record.
2. An agent remembers the outcome of work it finished, so later turns do not redo or contradict it.
3. An action, not only session start, receives the rules and memories its scope selects.
4. Delivery records injection only from adapter evidence, as `knowledge.delivery.observed` requires.
5. Feedback in provider private memory is imported as dormant rules.
6. Decisions made under the owner's delegation are kept apart from the owner's own rules.
