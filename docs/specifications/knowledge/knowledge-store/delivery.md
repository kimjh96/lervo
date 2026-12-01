# Knowledge delivery

Status: `active`
As of: 2026-12-02

This page defines how [the knowledge store](../knowledge-store.md) reaches a working agent for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

## Capabilities

Core reads two values and never names a provider.

- `contextCharacterLimit`, declared by each adapter: the largest hook output the provider takes into the model's context whole. Claude declares 9,000 characters, under Claude Code's 10,000-character cap on hook `additionalContext`; longer output is saved to a file and the model sees only a 2,000-character preview.
- `knowledgeChangeDelivery`, set per session: `next_tool_call` only after Lervo has observed that session's pre-tool hook run, otherwise `consequential_action_only`.

Change delivery is per session, not per provider, because the hook is not always there:

- Codex supports `PreToolUse` with `deny`, but only with a `.codex/hooks.json` entry and Codex's per-path hook trust. No `~/.lervo/workspaces/...` path is trusted today. The enforcement half of PR 2 adds the entry; until then a Codex session gets its rules with its prompts. Lervo worktrees are new paths each time, so if trust needs the owner's approval per path, Lervo does not ask: those sessions stay `consequential_action_only`, because asking for every worktree would interrupt the owner's work (`rule_304aa2496fe08f7935fb1c8c`).
- The hosted and managed Codex adapters run with `hooks: false`, so their sessions are `consequential_action_only`.
- The hosted Claude matcher covers `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, and `Bash`. A change waits for the next of those tools. `Bash` covers `git` and `gh`.

## What is delivered

Every delivery starts with `Lervo knowledge v<n> (sha256:<digest>)`, plus `Hub unreachable since <time>` when it applies. Between migration apply and the cleanup pull request merging, it also says: "The files under `docs/instructions/generated/` are stale; read rules with `lervo knowledge rules`."

Delivery follows the owner's decision of 2026-11-30: rules and memories reach an agent where they are needed, not all at once. Each delivery has a small fixed budget, gives a rule to a session once, and fills by relevance. The [rule lifecycle](rule-lifecycle.md) decides weight and scope; this page decides when.

A rule reads its weight, scope, and state from its own frontmatter, under `lervo.durableInstruction` as `weight`, `scope` (`paths`, `roles`, `phases`, `actions`), and `state`. The top-level `paths` list that [applied instruction preparation](../../execution/context-quality/applied-instructions.md#discovery-and-scope) reads is path scope too, and a literal path covers itself and everything below it. A rule that names none of them is an `active`, `normal` rule with no narrower scope. Every rule written before ADR-0687 reads that way. While a repository's authority is `repository`, delivery reads its rule files through the same selection, and the version line says the rules come from the repository's rule files.

### Session start

Within 2,000 characters, in this order:

1. The version line.
2. The `required` rules with no narrower scope.
3. Counts of the rules and memories that later actions may bring, and the commands that read any of them now: `lervo knowledge rules show <rule-id>` and `lervo knowledge skills show <name>`.

No other rule is delivered at session start, and skill bodies never are.

### Before an action

The pre-tool hook delivers the rules and memories whose scope matches the action an agent is about to take, and that this session has not received yet:

- when a session first reads or searches a path (`Read`, `Grep`, or a command the adapter classifies as reading it): the rules for that path, role, and phase. Claude Code edits an existing file only after reading it, so these rules are in context before the edit.
- before a commit, push, merge, or claim: the Git or `gh` command, or the `lervo` claim. The rules for that action are delivered.

For Claude and Codex, `PreToolUse` context reaches the model only with the result of the tool that triggered the hook, after that tool ran. That is why path rules ride on the first read. Where no read comes first, the hook denies the one call with the rules as its reason, and the agent repeats it after reading them: a `Write` of a new file, a shell command that changes a path it never read, and a commit, push, merge, or claim whose rules the session has not seen. The hook denies a call only when all of these hold:

- the action's scope has a `required` or `normal` rule this session has not received; a scope with only `reference` rules, or only rules already received, never denies;
- the session has not been denied for this scope before; a scope is denied at most once per session, and after that its rules ride on the next allowed call's context;
- the deny reason carries the full text of those rules, so the repeated call follows them.

That costs at most one extra tool call per scope per session. A scope is the action, or each path pattern of the rules the reason carries (`*` for a rule with no paths). A rule too long for the budget is named by ID and is never the cause of a deny.

Scope matches as follows:

- A rule with no narrower scope applies to every action. The first tool call of a session brings it, including a call Lervo does not classify, such as `pnpm test`.
- A path rule matches a read or write of a path its glob covers. A search of a directory matches a glob that covers everything inside it, never a narrower one, so a search of the whole checkout does not bring every path rule at once.
- An action rule matches the action it names, whatever paths it also names, because the hook does not read what a commit stages.
- An unknown role or phase never excludes a rule.
- A call that does several things, such as `cat a.ts && git commit`, is delivered for each part in order, under one version line.

A prompt carries rules only until Lervo first observes the session's pre-tool hook. Until then it delivers every rule the session's role and phase allow, by relevance, within 1,500 characters, once per session.

A matching rule that is `dormant`, or `reference`, is not delivered in full: the delivery carries one line with its title, its state, and the command that reads it. When the agent reads it, the read is `loaded`, and a dormant rule returns to `active` (reason `used_again`). It counts as `used` only when an acknowledgement or action rationale names it, as invariant 3 requires. That is how dormant, imported, and unsure rules find their way back.

Each delivery fits within 1,500 characters. Candidates are ordered by relevance: weight, how narrowly the scope matches, then the rule's used share of earlier deliveries. Rules that do not fit are named by ID with the command that reads them, and `knowledge.delivery.recorded` lists each one in `omittedRules` with reason `character_limit`. A rule left out beside others was not delivered, so the next call its scope matches brings it. A rule too long for any delivery is named once per session, until its text changes. Once delivery ships, the baseline records the measured hit rate for both budgets, and the budgets change only from those numbers.

### Once per session

A rule or memory delivered to a session is not delivered to it again, with two exceptions:

- its text changed since (see the next section);
- the provider compacted the session's context. The session's delivered set then empties, and the next actions deliver again. Each adapter declares the session-start sources after which the model no longer holds earlier deliveries. Claude Code declares `startup`, `clear`, and `compact`; a `resume` keeps the transcript, so it keeps the set. An adapter with no observable signal, Codex today, empties the set at each prompt, so each prompt carries its most relevant rules again. The acknowledgement gate still holds a Codex session's consequential actions on a changed rule set.

The delivered set is host-private state per provider session, beside the session epochs under `.lervo/state/terminal-integration/`, at most 256 sessions. It keeps each rule's content hash, so a changed text is delivered again. Two tool calls the provider runs at once may both deliver a rule; a rule is never withheld that way.

### Next tool call after a change

When the session's acknowledged rule-set digest differs from the current one, and the session is `next_tool_call`, the next pre-tool hook delivers the changes that concern this session: rules it already received, and rules whose scope matches the action it is taking.

- Added, changed, and removed rule text, with the old text of a changed rule.
- The paths this turn has already written or staged that fall in a changed rule's scope. This is a candidate list, not a finding.

For Claude and Codex alike, `PreToolUse` context reaches the model together with the result of the tool that triggered the hook. That tool has already run on the old rules. The delivery says so.

The hook's fast path reads only the store's current rule-set digest and the session's acknowledged one. PR 2 measures its latency on the Mac under the team's normal load before enabling it for every tool. If the 95th percentile exceeds 100 ms, the hook is limited to the tools that write or run commands, and the measured value is recorded in the baseline.

### Acknowledgement

`lervo knowledge ack --version <n> [--applied <rule-id>...]` records that the session saw version `n` and its rule-set digest: the hash of the applicable owner rules' text. Every later comparison uses the digest, not the version number. A version that changes only rebuildable items, or a reconnect that republishes the same rule text under a new number, holds nothing. Once rules have lifecycle profiles, the gate compares the delivery-set digest, which also covers each rule's state and weight ([rule lifecycle](rule-lifecycle.md#where-the-lifecycle-is-stored)).

## Enforcement points

The gate compares the session's acknowledged rule-set digest with the current one. If they differ, the action is refused with the pending change as the reason. A refusal is a deny decision, never injected context, so the action does not run.

| Action                    | Claude, direct terminal                                          | Claude, managed                           | Codex, direct terminal                                      | Codex, managed                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git commit`              | `PreToolUse` deny on the matched command; Lervo Git `pre-commit` | `PreToolUse` deny; Lervo Git `pre-commit` | `PreToolUse` deny in a trusted path; Lervo Git `pre-commit` | Lervo Git `pre-commit`                                                                                                                                |
| `git push`                | `PreToolUse` deny; Lervo Git `pre-push`                          | `PreToolUse` deny; Lervo Git `pre-push`   | `PreToolUse` deny in a trusted path; Lervo Git `pre-push`   | Lervo Git `pre-push`                                                                                                                                  |
| `gh pr merge`             | `PreToolUse` deny                                                | `PreToolUse` deny                         | `PreToolUse` deny in a trusted path; otherwise none         | Unreachable: a managed Codex session cannot run it ([ADR-0013](../../../decisions/execution/providers/0013-provider-neutral-managed-write-bridge.md)) |
| Assignment or lease claim | The Lervo CLI checks before writing                              | Same                                      | Same                                                        | Same                                                                                                                                                  |

### Lervo Git hooks

- Lervo installs them in the checkout's Git hooks directory (`git rev-parse --git-path hooks`), which is not repository content.
- An existing hook there is kept and called first; Lervo never overwrites it.
- When `core.hooksPath` points somewhere Lervo does not own, such as a husky directory, Lervo installs nothing there and the checkout relies on the provider hook alone.
- A hook finds the agent session through the Lervo workspace binding of the worktree it runs in.
- **No agent session:** a commit or push with no bound agent session, a person's included, is allowed. It is recorded as `knowledge.action.checked` with `actor: unmanaged` and `outcome: allowed`. A person never has to run `lervo knowledge ack`.
- **Fail open:** the hook gives its Lervo call 2 seconds. If `lervo` is missing, fails, or times out, the hook lets the action run and records `outcome: failed_open` when it can. When it cannot write the event, it leaves a marker file under the checkout's Git directory (`git rev-parse --git-path lervo/failed-open`) with the action kind and time. The next Lervo call in that checkout reads the marker, records the missing `knowledge.action.checked` with `outcome: failed_open`, and removes the marker. A broken install never blocks a commit. The gate is a backstop, never an admission gate on a person.

Each pair marked "none," `git commit --no-verify`, an unbound agent session, a failed-open hook, and a checkout whose `core.hooksPath` Lervo does not own run on a possibly stale version. ADR-0687 lists these under Limits.

## Proposals for repository documents

The owner delegated this decision to the product owner, who made it on 2026-11-30: Lervo keeps a fix proposal in the store, the next pull request that touches the document applies it, and Lervo never writes repository bytes on its own.

Harvest stores freshness, normalization, and canonicalization results as proposals ([the store contract](../knowledge-store.md#convergence-under-store-authority)). A proposal is pending in a checkout while that checkout's committed bytes are its base. The offer only runs under `store` authority.

### Offer

The commit gate and the Stop hook offer the pending proposals for the documents the session's change touches:

- **Which paths.** Both read the paths the checkout changes against its HEAD, staged or not, so no pre-edit hook is needed. This covers the staged change of a commit, and the edits a turn leaves uncommitted at Stop.
- **Commit gate.** When the pre-tool hook classifies a `git commit`, it adds the offer to the context it returns. If the same call is denied for rules, the offer joins the deny reason. The commit still runs, because the agent applies a proposal as a separate commit after its own.
- **Stop.** The first `Stop` of a turn blocks once with the offer, after any reason a conversation's reconciliation gives. The second `Stop` only lets the turn end. The Stop gives the offer 1,500 ms.
- **Once.** A proposal is offered to a session once for each version of its content. A proposal the checkout's bytes already hold, or that `apply` already wrote there, is not offered.
- **Merge.** For each proposal, the offer merges the document's base, the checkout's working-tree bytes, and the proposal three ways. A change on one side takes that side. Text changed on both sides goes through `git merge-file`, and overlapping changes, or a deletion against an edit, are a conflict. The offer says which.
- **Frozen list.** The offer reads the checkout's `.prettierignore` frozen list at offer time, not the list stored on the proposal. A line the change already deleted counts as removed. A line still listed is named, and `apply` deletes it.
- **Bounds.** An offer names at most 8 proposals; `lervo knowledge proposals` lists the rest. Each hook prepares the offer within its deadline and records `offered` only once it holds the text. An offer that could not be read in time is neither given nor recorded, and the next commit or Stop tries again. The hook never holds an action for an offer.

### The agent's answer

- `lervo knowledge proposals [--json]` lists the proposals pending in this checkout with their merge status and frozen-list line.
- `lervo knowledge proposals apply <proposal-id>` writes the merged document into the working tree and deletes its frozen-list line if the list still names it. It stages and commits nothing; the agent commits it as its own commit in the same pull request. A conflict writes nothing, and the agent merges it by hand or declines it.
- `lervo knowledge proposals decline <proposal-id> --reason <code>` records the decline with one of three reason codes. `out_of_scope` keeps the proposal for the next pull request that touches the document. `incorrect` and `superseded` remove it in the version that records the decline. Convergence may later derive a new proposal for the document, which is offered as new.

The session is the one Claude Code names (`CLAUDE_CODE_SESSION_ID`) or the one `--session` passes. Without either, a decline uses the session the proposal was offered to, and refuses with `knowledge_proposal_session_unknown` when it was offered to none.

### Settlement

Each convergence worker turn under `store` authority settles the store's proposals against the convergence checkout's HEAD, after harvest:

- **Applied.** A commit applied a proposal when the document's committed bytes equal the proposal's content, or the bytes `apply` merged with that session's change. That covers a proposal applied by hand. The version that removes the proposal records `applied` with the commit that last changed the document. A worktree's commit settles once it reaches the convergence checkout, so a pull request that never merges leaves the proposal pending for the next one.
- **Aged.** A proposal still pending 7 days after its current lifetime began records `aged`, once per lifetime. The lifetime begins with the first version that stored the item after its last removal, so changes that accumulate in it never restart the wait. The pending count in [Lervo debt](../../execution/operating-attention/report-contract.md) reads its oldest age from the same point, and its reason becomes `knowledge_proposal_aged` once one has waited 7 days.
- **Pruned.** Proposals for other bases, such as a base the checkout has left or another checkout's, cannot grow without bound. Each document keeps at most 4 proposals across every base. Settlement removes the ones past the cap whose lifetime began earliest, and never one pending in the convergence checkout. Pruning records no proposal event; the version's `itemChanges` lists each removal.

Harvest stays the only writer of proposal content. A decline and settlement only remove proposals, as an `origin: lervo` write that names each item's content hash. If another write changed one first, nothing is removed and the next turn decides again. Harvest in turn writes a group only while the store still holds each proposal as the view's base applied it, so a removal is never undone by a harvest planned before it. A failed settlement is retried next turn and never fails the convergence turn.

### Offer record

Which proposal was offered to which session is kept in the repository's common Git directory (`git rev-parse --git-common-dir`), at `lervo/knowledge-proposal-offers.json`. That is not repository content, and every worktree of the checkout shares it with the convergence worker. For each proposal item it keeps the item's content hash when offered, the session's digest, the time, and the hash of the bytes `apply` wrote. It holds no path, text, or session ID, and keeps the newest 256 offers of proposals the store still holds. A lost or unreadable record means a proposal may be offered once more, and `applied` may lack its session.

Each step is recorded as `knowledge.proposal.recorded`, so check 5 can count proposals offered, applied, declined, and aged.

## Observing injection and use

- `selected` and `loaded` are what Lervo chose and placed in the hook output.
- `injected` is recorded per rule as `observed` or `unknown` in `knowledge.delivery.observed`. Its only evidence kind is `provider_transcript_match`: the delivered text appears in the provider's own session transcript as context the model received. Output that spilled to a file preview is not injected.
  - Each context delivery whose hook knows the session's transcript waits in the session's delivery state, with the transcript size when the hook answered, at most 16 per session. A denied call's reason is not hook context, so a deny is not observed.
  - After a `Stop`, a detached `observe-knowledge` process reads each waiting session's transcript from that size, at most 16 MiB, and asks the adapter for the hook context the provider recorded as given to the model. Claude Code records it as an `attachment` of type `hook_additional_context`. Hooks never parse transcripts.
  - A loaded rule is `observed` when its full text, as delivered, appears in that context. A rule whose text changed since, or that the context shows cut short, is `unknown`. A delivery stays waiting until the transcript has grown past it, and below writer schema 19 nothing is recorded.
  - One observer runs per checkout at a time, and a session and turn are observed once. A delivery that a hook's state write brings back after it was settled is dropped without a second record. A provider without a knowledge reading, Codex today, queues nothing to observe.
- `used` is recorded only when an acknowledgement's `--applied` list or an action rationale names the rule.
- The used share, `used` over `loaded`, is reported per rule, per repository, and per adapter by `lervo knowledge rules usage`. Every count is of rule loads: one rule delivered in full to one session, counted once however often that session received it. Per rule, that is a count of sessions. `loaded` comes from the `loadedRuleIds` of `knowledge.delivery.recorded`, whose `adapter` names the adapter. `used` comes from the same session's `knowledge.delivery.acknowledged` naming that rule. No action rationale is recorded yet, so acknowledgements are the only evidence.
- Only a session that recorded an acknowledgement shows use or non-use. One that applied no rule still counts. A load in a session that never acknowledged is reported apart as `loadedUnacknowledged` and stays out of the share, so a share is unknown until acknowledgements exist, never zero. A rule named in a session that never loaded it is reported apart and never counts as used. A low share is the signal to change selection, never to add rules.
- Selection orders by used share only once acknowledgements exist to measure it. Until the acknowledgement gate of PR 2b ships, few sessions acknowledge, so most shares are unknown, and delivery orders by weight and scope narrowness alone. Dormancy for a rule or memory that goes unused stays off until Lervo can measure how often a followed rule is also cited ([rule lifecycle](rule-lifecycle.md#measurement)).
