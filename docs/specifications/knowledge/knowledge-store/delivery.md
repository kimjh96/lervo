# Knowledge delivery

Status: `active`
As of: 2026-12-01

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

An agent session also receives its own memory's subject lines within what the rules leave, and its entries' text later, by scope or by what its prompt names ([agent memory entries](agent-memory-entries.md#delivery)).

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

- A freshness, normalization, or canonicalization proposal is offered when the session's staged change includes the document it is about. The commit gate or the Stop hook reads the staged paths, so no pre-edit hook is needed. A proposal is based on the document's committed bytes, so the offer merges base, staged bytes, and proposal three ways ([the store contract](../knowledge-store.md#convergence-under-store-authority)).
- The agent applies the proposal as a separate commit in the same pull request, or declines it with a reason code.
- A proposal left unapplied for 7 days raises `knowledge_proposal_aged` attention.
- Each step is recorded as `knowledge.proposal.recorded`, so check 5 can count proposals offered, applied, declined, and aged.

### The offer

- **Who.** Only an agent session is offered proposals: the agent comes from the session's launch record (`session-agent.ts`), never from the environment alone. A session no record names an agent of is offered nothing, as a person's commit is.
- **When.** Its order beside the other gates is fixed, as theirs is:
  1. At a commit's `PreToolUse`, knowledge delivery and its acknowledgement gate answer first. Only a commit they let run is offered proposals, in the same answer's context.
  2. At `Stop`, conversation reconciliation and the commitment gate answer first. Only a turn they let end is offered proposals. That `Stop` is refused once, so the agent reads the offer.
- **Base branch.** A proposal belongs to the branch its pull request lands on: the default branch `origin` names, or `HEAD` in a checkout with no remote default. It is pending while that branch still holds its base bytes, so it keeps being offered and ages while unapplied there.
- **What.** Each pending proposal whose document the pull request touches: a path the branch changed since its merge base with the base branch, or one the index changes now. A change committed in the same command that staged it (`git add X && git commit`, `git commit -a`, `git commit X`) is therefore offered at the next `Stop`, if not at the commit. A proposal the branch already holds, as itself or as the merge `apply` wrote, is not offered again. The offer merges base, the index's bytes, and the proposal three ways (`git merge-file`). It says whether the merge applies cleanly or conflicts, and names the commands below. `offered` is recorded once per session and proposal content, so neither gate offers it to that session again.
- **Apply.** `lervo knowledge proposal apply <proposal-id>` merges base, the working tree, and the proposal three ways, and writes the result into the working tree. In the same change it keeps the document's frozen-list line and records the hash of the new bytes above it (schema 2, [migration](migration.md#prettier)). Prettier therefore keeps skipping bytes Lervo reviewed, and the committed bytes still match the proposal. `apply` does not format: that would tie it to each repository's Prettier version and configuration. It commits nothing: the agent commits the result as its own separate commit. A conflict writes nothing, and a deletion leaves the frozen list, because a listed path must exist.
- **Applied.** A gate settles a proposal once the base branch's bytes equal the merge `apply` wrote, or equal the proposal itself because it was applied by hand. A commit only on the pull request's branch settles nothing, so an abandoned pull request takes no proposal with it. The proposal item is removed, and `applied` is recorded in one version, with the base branch's last commit to the document and the session that observed it.
- **Decline.** `lervo knowledge proposal decline <proposal-id> --reason out_of_scope|incorrect|superseded` runs from the agent's session. It removes the item and records `declined` with the reason, in one version. `lervo knowledge proposal list` shows what the store holds, and whether each proposal is pending or aged here.
- **Aged.** After each harvest, the resident records `aged` once per proposal content left pending 7 days or more. Operating attention shows `knowledge_proposal_aged` as Lervo debt, with the count and the oldest proposal's time.
- **Time.** The gate has its own 3 seconds at a commit's `PreToolUse`, apart from knowledge delivery's 3, so both fit the knowledge hook's 10-second provider timeout; it has the same 3 seconds at `Stop`. On a store of 1,000 proposals it took 344 to 663 ms at a host load average of about 8.
- **Unchecked.** The check may not finish: the launch records or the store may not read, the store's writer may be too old to record, Git may fail, the provider reading may fail to classify the tool call (which may have been a commit), or the gate may pass its time. Then nothing is offered and nothing passes as checked. The answer says so, and `knowledge_proposal_unchecked` Lervo debt stays, with its reason and count, until a later check finishes.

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
