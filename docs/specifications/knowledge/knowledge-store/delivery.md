# Knowledge delivery

Status: `active`
As of: 2026-12-04

This page defines how [the knowledge store](../knowledge-store.md) reaches a working agent for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

## Capabilities

Core reads two values and never names a provider.

- `contextCharacterLimit`, declared by each adapter: the largest hook output the provider takes into the model's context whole. Claude declares 9,000 characters, under Claude Code's 10,000-character cap on hook `additionalContext`; longer output is saved to a file and the model sees only a 2,000-character preview.
- `knowledgeChangeDelivery`, set per session: `next_tool_call` only after Lervo has observed that session's pre-tool hook run, otherwise `consequential_action_only`.

Change delivery is per session, not per provider, because the hook is not always there:

- Codex supports `PreToolUse` with `deny`, but only with a `.codex/hooks.json` entry and Codex's per-path hook trust. No `~/.lervo/workspaces/...` path is trusted today.
  - Lervo adds the entry: one `PreToolUse` group with the matcher `Bash|apply_patch`, whose only handler runs the terminal hook with `--knowledge`. The user's own groups stay as they are.
  - Lervo worktrees are new paths each time, so if trust needs the owner's approval per path, Lervo does not ask. Those sessions stay `consequential_action_only`: their prompts carry their rules, and Lervo's Git hooks and the claim check hold their actions. Asking for every worktree would interrupt the owner's work (`rule_304aa2496fe08f7935fb1c8c`).
  - The Codex reading classifies the consequential actions in a shell command, and the files an `apply_patch` call adds, updates, deletes, or moves to. It does not classify a shell read, so a read brings only the rules with no narrower scope.
  - Lervo observes neither Codex's compaction nor what reached its model. Each Codex prompt empties the session's delivered set, and a Codex delivery is never `observed`.
- The hosted and managed Codex adapters run with `hooks: false`, so their sessions are `consequential_action_only`.
- The hosted Claude matcher covers `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, and `Bash`. A change waits for the next of those tools. `Bash` covers `git` and `gh`.

## What is delivered

Every delivery starts with `Lervo knowledge v<n> (sha256:<digest>)`, plus `Hub unreachable since <time>` when it applies. Between migration apply and the cleanup pull request merging, it also says: "The files under `docs/instructions/generated/` are stale; read rules with `lervo knowledge rules`."

Delivery follows the owner's decision of 2026-11-30 for rules with a narrower scope: they reach an agent where they are needed, not all at once. Each delivery has a small fixed budget for them, gives a rule to a session once, and fills by relevance. Rules that apply to every action are the exception ([ADR-0719](../../../decisions/knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)): every session receives all of them in full, from a set Lervo builds once per rule set, and no budget, deadline, or rule ID order leaves one out. The [rule lifecycle](rule-lifecycle.md) decides weight and scope; this page decides when.

A rule reads its weight, scope, and state from its own frontmatter, under `lervo.durableInstruction` as `weight`, `scope` (`paths`, `roles`, `phases`, `actions`), and `state`. The top-level `paths` list that [applied instruction preparation](../../execution/context-quality/applied-instructions.md#discovery-and-scope) reads is path scope too, and a literal path covers itself and everything below it. A rule that names none of them is an `active`, `normal` rule with no narrower scope. Every rule written before ADR-0687 reads that way. In the store, a rule's profile overrides that, and Lervo derives the scope of a rule whose text names none ([Deriving scope](rule-lifecycle.md#deriving-scope)). While a repository's authority is `repository`, delivery reads its rule files through the same selection, and the version line says the rules come from the repository's rule files.

### The set of rules for every action

A rule in force with no path, role, phase, or action scope applies to every action. Every such rule is delivered in full, whatever its weight or dormancy, never as a title line, and never named in place of its text ([ADR-0719](../../../decisions/knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)).

- **Built once.** The store's writer builds their delivered text, in rule ID order, after each version that changes an owner rule or its lifecycle profile. It keeps the set in one private file per project beside the store, `<store directory>/delivery/repository-rules.json`, which every checkout and worktree of the project on the host reads. The file records the store version, its digests, the newest store event when the rules were read, and any rule that could not be read. While the repository holds its rules, the set is built for each hook from the checkout's rule files and not kept.
- **Read by hooks.** A hook reads the file and checks it against only the store events after the position it records. A later version that touched an owner rule or a rule profile, or a migration, makes it stale. A missing, unreadable, or stale set is built whole in process from the store and written. The store is opened read-only first and created when this host never made it. A store that still does not open leaves the found set, delivered with a line saying Lervo could not check it. With no set and no store, the session is told it received none and to read `lervo knowledge rules`. No hook deadline drops the set.
- **Misses.** Each of those cases adds one entry to the private file `.lervo/state/knowledge/repository-rule-set-misses.json` under the evidence root: `at`, `reason` (`missing`, `invalid`, `stale`, `unchecked`, or `unbuildable`), and `hook`. It keeps the last day, at most the newest 32, and is rewritten whole without a lock. The attention report shows one `repository_rule_set_missed` item while it holds an entry.

### Session start

Claude settings carry one Lervo group of four `SessionStart` handlers with the matcher `startup|clear|compact`, which run the terminal hook with `--rule-part 1` to `--rule-part 4`. Claude Code takes each handler's answer whole up to 10,000 characters, so the set is split into parts of whole rules of at most 8,400 characters. Each handler prints its part after the version line and the heading `Owner rules that apply to every action, in full (part n of m):`, or nothing when the set has fewer parts. Part 1 also names unreadable rules and an unchecked set. A rule longer than a part reaches the model whole in no hook answer, so part 1 names it by ID with the command that reads it. When the set needs more than four parts, the fourth says how many follow, and they come with the first tool call. A part handler reads only the set and records no delivery event. It leaves the rules it printed, with their printed content hashes, in `.lervo/state/terminal-integration/rule-parts/<session>.<transcript size>.<part>.json`. The session's next prompt or tool call takes the evidence of the start its epoch names, counts those rules as delivered at those hashes, and records them as loaded at the start; evidence of an earlier start is removed unread, and any a day old is removed. A part that failed or timed out leaves none, so that call sends its rules in full.

The base block's handler answers, within 2,000 characters for its knowledge, in this order:

1. The version line.
2. The rules for every action, in full, only when the merged settings files run no part handler for the start's source; those that do not fit come with the first tool call. With part handlers, the base leaves these rules to them and never counts them as delivered.
3. Counts of the rules with a narrower scope and the memories that later actions may bring, and the commands that read any of them now: `lervo knowledge rules show <rule-id>` and `lervo knowledge skills show <name>`.

No rule with a narrower scope is delivered at session start, and skill bodies never are. A resume keeps the transcript, so no part handler runs and nothing is recorded again.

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

A prompt carries rules only until Lervo first observes the session's pre-tool hook. Until then it delivers every rule the session's role and phase allow, by relevance, within 1,500 characters for rules with a narrower scope, once per session, and the rules for every action as a tool call does.

A matching rule that is `dormant`, or `reference`, is not delivered in full: the delivery carries one line with its title, its state, and the command that reads it. When the agent reads it, the read is `loaded`, and a dormant rule returns to `active` (reason `used_again`). It counts as `used` only when an acknowledgement or action rationale names it, as invariant 3 requires. That is how dormant, imported, and unsure rules find their way back.

A rule delivered in full is its Markdown without the frontmatter, after `Owner rule <rule-id>:`. The frontmatter is Lervo's metadata, and it was 35% of the characters of the 22 rules in force on 2026-12-04. When the rule's profile names documents, one line follows: `Documents it names: <path> · <path>`. The agent reads them before relying on the rule.

Rules with a narrower scope fit within 1,500 characters per delivery. After them, each answer carries every rule for every action that the session has not received, in full, within its own room: up to 4,000 characters for Claude and 1,500 for Codex, and at least one whole rule. Rules that do not fit are deferred, never omitted: the answer says how many follow, and the next answer carries them. That covers a session whose settings have no part handlers, a part that left no evidence, a Codex session, and a rule added or changed during a session. Only a rule longer than one part of the provider's answer (8,400 characters for Claude) is named by ID instead, once per session until it changes, and appears in `omittedRules` with reason `character_limit`.

Candidates with a narrower scope are ordered by relevance: weight, how narrowly the scope matches, then the rule's used share of earlier deliveries. A rule whose paths match the call therefore comes in full before the rules for every action. The line that names left-out rules shortens itself down to a count, and packing reserves only that count's length. A rule that fits beside the count is never left out to make room for IDs; before 2026-12-04, a fixed 300-character reserve kept the 1,067-character ADE craft rule out of every delivery while any other rule waited. Rules that do not fit are named by ID with the command that reads them, and `knowledge.delivery.recorded` lists each one in `omittedRules` with reason `character_limit`. A rule left out beside others was not delivered, so the next call its scope matches brings it. A rule too long for any delivery is named once per session, until its text changes. Once delivery ships, the baseline records the measured hit rate for both budgets, and the budgets change only from those numbers.

### Once per session

A rule or memory delivered to a session is not delivered to it again, with three exceptions:

- its text changed since (see the next section);
- it did not reach the model. A hook past its deadline prints nothing, so its delivery is neither recorded nor kept in the delivered set; this holds for session starts, prompts, and tool calls alike. When the observer settles a delivery and finds a rule or memory entry `unknown`, the entry leaves the delivered set while the session still holds that same text, and the next delivery sends it again. One text goes again at most 3 times per session (`redelivered` in the session's state), so a text the transcript never shows whole is not sent at every call. Before 2026-12-05 neither held: on 2026-12-04 at 06:36Z Eren's room session recorded `rule_177a0e8b` as delivered by a pre-tool hook that ran 3,946 ms against its 3,000 ms budget and printed `{}`, the observer found the rule `unknown` 50 seconds later, and the session never received it. A delivered set written before revision 2 is therefore read as empty once;
- the provider compacted the session's context. The session's delivered set then empties, and the next actions deliver again. Each adapter declares the session-start sources after which the model no longer holds earlier deliveries. Claude Code declares `startup`, `clear`, and `compact`; a `resume` keeps the transcript, so it keeps the set. An adapter with no observable signal, Codex today, empties the set at each prompt, so each prompt carries its most relevant rules again. The acknowledgement gate still holds a Codex session's consequential actions on a changed rule set.

The delivered set is host-private state per provider session, beside the session epochs under `.lervo/state/terminal-integration/`, at most 256 sessions. It keeps each rule's content hash, so a changed text is delivered again. Two tool calls the provider runs at once may both deliver a rule; a rule is never withheld that way.

The same state keeps three values for enforcement. They stay on the host and never enter an event.

- `baseline`: the delivery-set digest and version the session was first given, at any delivery. A compaction does not empty it.
- `changeToldDigest`: the delivery-set digest whose change the session was last told in full.
- `writtenPaths`: the repository-relative paths this turn's tool calls wrote, newest last, at most 64. Each prompt empties it.

An unreadable state reads as a session that received nothing and has no baseline. An agent session is then held until it acknowledges, never let through on a guess.

### Next tool call after a change

A session is compared from its acknowledgement, or else its baseline ([Acknowledgement](#acknowledgement)). When that digest differs from the current delivery-set digest, and the session is `next_tool_call`, the next pre-tool hook tells the change once, before the call's own rules:

- Each rule the session received whose text changed, with the text it received and the text now. Each rule it received that no longer applies, with the text it received. A superseded or retired rule counts as no longer applying. Agent memory the session received shares its delivered set but is never an owner rule: an entry that is no longer delivered, because it went to rest or left the store, is told as memory, by its subject and why it stopped, such as the record it was about or the revert that undid it, and asks no acknowledgement. Memory is not part of the delivery-set digest, so a memory change alone tells nothing: an entry that went to rest stays in the session's delivered set, and in what the session was given, until an owner-rule change is told, which tells the memory with it.
- The paths this turn wrote, and the paths the checkout has staged, that fall in a changed rule's earlier or current scope. A rule without paths covers all of them. This is a candidate list, not a finding.
- For a session the gate holds, how to acknowledge.

A rule whose file or lifecycle profile cannot be read is never reported as changed or removed, because whether it changed is unknown. The change names it instead, with the text the session last received, which still applies, and keeps that text in the session's delivered set. An unreadable rule the session never received is named by ID. While the repository holds its rules, an unreadable rule file leaves the rule-set digest, so this is also what a held action's reason says when nothing else changed. A rule the session has not received is not a change to it. Delivery brings it before the reads and actions its scope covers, including the same call, by the selection above. A change with no received rule, such as a new rule or a lifecycle change, still tells the session that the rules changed.

The change shares the call's 1,500-character budget. A change that does not fit is named by ID and comes with the next call, and the session is marked told only once every change fit. The session's delivered set takes each change it was told. While the repository holds its rules, the hook keeps the text of each rule file it delivers in this host's content store, so the earlier text stays readable after the file changes. A change whose earlier text this host no longer has says so.

For Claude and Codex alike, `PreToolUse` context reaches the model together with the result of the tool that triggered the hook. That tool has already run on the old rules. The delivery says so.

The hook's fast path compares the current digest with the session's in memory, after the rules the hook already reads for its delivery. It adds no read of its own. Measured on the Mac on 2026-12-01 at a load average of 11 to 18, in four runs of 120 calls per tool, the hook answered in process with a 95th percentile of 3 to 21 ms. The exception was a run started right after a full build, at 113 ms. Telling a change took 28 to 55 ms, 216 ms after the build. That includes the `git diff --cached` it runs to list staged paths. A whole hook process, which pays Node's start, took 181 to 533 ms at the 95th percentile. That cost is 2a's: the same process already runs on every tool call the matcher covers, and the installed launcher sends it to the resident context server when one runs. The fast path stays under 100 ms, so the hook keeps every tool, and [the baseline](../../../evidence/quality/knowledge-store-baseline.md#pre-tool-hook-latency) records the values.

### Acknowledgement

`lervo knowledge ack --version <n> [--applied <rule-id>...]` records that the session saw version `n` and its rule-set digest: the hash of the applicable owner rules' text.

- While the repository holds its rules, the store's versions carry none of them. The acknowledgement records the digest of the rules the session's checkout delivers, which is the digest its version line names.
- The command finds the session from `--session`, or the provider session variables (`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`) through the same resolver as the gate. It finds the agent from `--agent`, else the session's hosted launch record. `LERVO_AGENT_ID` alone names no agent.

The gate compares delivery-set digests, which also cover each rule's state and weight ([rule lifecycle](rule-lifecycle.md#where-the-lifecycle-is-stored)). It never compares version numbers. A version that changes only rebuildable items, or a reconnect that republishes the same rule text under a new number, holds nothing. A session is compared from the first of these that it has:

1. Its newest acknowledgement.
   - In the store, the delivery set is restored at the acknowledged version from the versions' item changes. It is used only when that version's rule-set digest equals the one the acknowledgement recorded. An acknowledgement made while the repository held the rules names a store version whose history is another set, so after the move it is no basis.
   - While the repository holds its rules, its rules have no profiles, and the recorded digest is compared as it is.
2. Its baseline, the delivery set it was first given. A baseline is not an acknowledgement, and a check records none for it.
3. Nothing. An agent session that never received rules is held until it acknowledges.

## Enforcement points

The gate compares the session's digest ([Acknowledgement](#acknowledgement)) with the current delivery-set digest. If they differ, the action is refused with the pending change as the reason. After the version line, the reason says "Held:" and names the action that did not run. A refusal is a deny decision, never injected context, so the action does not run.

Who acts:

- The provider names its session in the hook input and in every command the session runs.
- The session's agent is the one its hosted launch record names, read through the same resolver memory uses. `LERVO_AGENT_ID` alone names no agent: a hook the resident context server answers runs with the server's environment, and a command's environment is its caller's.
- A command whose environment names two provider sessions, as when one provider runs inside another, is the session whose record names an agent.
- A session no record names, including the owner's own terminal, is `unmanaged`. Its action is recorded as `allowed` and never held.
- When the launch records do not read, whose session it is stays unknown. Each commit, push, merge, or claim then runs unchecked and is recorded as `failed_open` and `unverified`, with null digests, as for a check that missed its deadline. It is never recorded as a person's allowed action (owner rule `rule_71ba2fb394f82b0827829cd2`).

Each enforcement point records `knowledge.action.checked` for each action it checks, once the store takes schema 20 events. Before that, no session can acknowledge, so the gate holds and records nothing.

A provider hook that runs out of its 3-second budget, or fails, answers nothing, and the call runs. The hook classifies the call before its deadline starts. Each commit, push, merge, or claim the call runs is recorded as `failed_open` at `provider_hook`. A record that cannot be written within one more second leaves the failed-open marker instead (owner rule `rule_71ba2fb394f82b0827829cd2`). This matters most where the provider hook is the only gate: `gh pr merge`, and a checkout where Lervo installed no Git hook. A check that finishes after its deadline records nothing, because its answer was never used.

| Action                    | Claude, direct terminal                                          | Claude, managed                           | Codex, direct terminal                                      | Codex, managed                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git commit`              | `PreToolUse` deny on the matched command; Lervo Git `pre-commit` | `PreToolUse` deny; Lervo Git `pre-commit` | `PreToolUse` deny in a trusted path; Lervo Git `pre-commit` | Lervo Git `pre-commit`                                                                                                                                |
| `git push`                | `PreToolUse` deny; Lervo Git `pre-push`                          | `PreToolUse` deny; Lervo Git `pre-push`   | `PreToolUse` deny in a trusted path; Lervo Git `pre-push`   | Lervo Git `pre-push`                                                                                                                                  |
| `gh pr merge`             | `PreToolUse` deny                                                | `PreToolUse` deny                         | `PreToolUse` deny in a trusted path; otherwise none         | Unreachable: a managed Codex session cannot run it ([ADR-0013](../../../decisions/execution/providers/0013-provider-neutral-managed-write-bridge.md)) |
| Assignment or lease claim | `lervo assignment claim` checks before writing                   | Same                                      | Same                                                        | Same                                                                                                                                                  |

### A push without Git's hooks

Git runs no hook for `git push --no-verify`, so neither the repository's pre-push check nor Lervo's Git `pre-push` sees such a push. In a checkout that runs its repository's own hooks, agents never push that way ([ADR-0704](../../../decisions/operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md)), so the Claude and Codex pre-tool hooks refuse it there:

- **Where.** Only in a checkout whose Git config sets `lervo.repositoryHooks` to `true`, read with `git config --bool` as Lervo's Git hook reads it. Only there does the repository keep a pre-push check that the push would skip, and only there has its owner chosen to run it. Elsewhere such a push runs as before, through the knowledge gate like any push, just as `git commit --no-verify` does (ADR-0687): a person may tell an agent to push past a hook of their own, and Lervo's gate alone does not justify refusing it. The value is read only for a push that skips the hooks; a value that cannot be read within a second counts as not set, as it does for the Git hook.
- **What is refused.** A `git push` statement that passes `--no-verify`, or an abbreviation Git takes for it (`--no-veri` and longer), when no later `--verify` turns the hook back on. Also refused is a push whose global `-c core.hooksPath=<dir>`, `--config-env core.hooksPath=<variable>`, or `--config-env=core.hooksPath=<variable>` points Git at other hooks, the key in any case. Words after `--` are refspecs.
- **When.** Before anything else at the tool call. The refusal does not wait for the session's rules or the knowledge gate, and no `knowledge.action.checked` is recorded for it, because the push never runs. It holds in every session the provider hook sees in such a checkout, the owner's own Claude or Codex terminal included. A person's push from a plain terminal runs as before.
- **The record.** Each refusal adds one attempt to the private file `.lervo/state/knowledge/git-push-verify-skipped.json` under the main checkout, which every linked worktree shares. An attempt holds `at`, `provider` (`claude` or `codex`), `sessionDigest` (the sha256 of the provider session id, as `knowledge.action.checked` records it), and `agentId`. That is the agent the session's launch record names, or null when none names it or the records do not read. It holds no command text, remote, ref, or path. The file keeps the attempts of the last day, at most the newest 32. It is rewritten whole without a lock, so of two refusals in the same instant one may be lost; both pushes are still refused.
- **A record that cannot be written.** Finding the agent and writing the record share one second. The push is refused either way, and its reason says whether Lervo recorded the attempt as `git_push_verify_skipped` or could not record it (owner rule `rule_71ba2fb394f82b0827829cd2`). A missing attempt therefore means the agent was told so; it never means the push ran.
- **Attention.** While the last day holds an attempt, the attention report shows one `git_push_verify_skipped` item (`observed`): `count`, `firstAt`, `since` (the newest attempt), `agentIds` (at most eight), and `unattributed`, the attempts no launch record names. It is non-blocking, `actionOwner: agent`, and `requiresUserAction: false`, because each push was refused before it ran.
- **What it cannot see.** A managed Codex session runs no pre-tool hook, nor does Codex in a path its owner has not trusted. The hook does not read a push inside `sh -c`, a script, or a Git alias, or one that sets Git's configuration through `GIT_CONFIG_*` variables. Such a push still runs no hook, and nothing records it. The opt-in is read in the session's working directory, so a push into another checkout through `cd` or `git -C` is judged by the session's own checkout.

### A heavy check

The Claude Code pre-tool hook also replaces a heavy check, such as `pnpm test`, `tsc`, or `cargo build`, with a command that first takes one of the host's check slots ([ADR-0717](../../../decisions/execution/verification/0717-cap-concurrent-heavy-checks-on-one-host.md)):

- **The answer.** `hookSpecificOutput.updatedInput` holds the call's input with `command` replaced, prefixed by the hook runtime's own `check-slots acquire`, and `additionalContext` adds one line naming the slot. The answer carries no permission decision, so Claude Code checks the replaced command against the owner's rules.
- **When.** The hook decides the rewrite from the call alone, before its knowledge deadline starts. Every answer that lets the call run carries it, including one whose knowledge work ran out of time. A deny needs none.
- **Where.** Only in the `bypassPermissions` and `auto` permission modes, which the hook input names as `permission_mode`, and only for a command whose other statements are short commands that end with it. Elsewhere the command runs as it is, and the context says it has no slot.
- **Codex.** Codex takes a replaced command only with `permissionDecision: "allow"`, which would skip its own approval policy, so its reading declares no rewrite and its heavy checks run without a slot.

### A merge while a CLI release is in flight

Between a release merge and its tag, the Claude and Codex pre-tool hooks refuse an agent's `gh pr merge` into the checkout's repository, so the base stays still until the release is tagged ([ADR-0712](../../../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)).

- **The signal.** ADR-0686's first, read from local Git for `origin` and its default branch (`main` when `origin/HEAD` is unset) right after the hook fetches that branch into its remote-tracking ref and the `v*` tags into local tags: a `lervo-release[bot]` preparation on the fetched base that no `v*` tag contains. The tags are read locally, never with `git ls-remote`. A local `v*` tag that differs from the remote one fails the fetch, so the merge is refused as unreadable. The fetch and the read share 5 seconds and run only for a merge. An open release pull request holds nothing, and a checkout without an `origin`, or whose fetched base lacks the workflows, holds no merge.
- **Another repository.** A merge whose `--repo` or `-R` names another `owner/name` than `origin` runs. One that names the checkout's own repository, in any case or with a host or URL, is refused like any other.
- **Unreadable.** A fetch or Git read that fails or does not finish in time refuses the merge with `release_unreadable`, since a merge cannot be undone and the agent can try again.
- **The record.** `.lervo/state/knowledge/gh-pr-merge-release-held.json` under the main checkout keeps the newest 32 attempts of the last day: `at`, `provider`, `sessionDigest`, `agentId` or null, `pullRequest` (the named number or null), and `reason`. It holds no command text, title, or branch. A record that cannot be written within a second is named in the refusal; the merge is refused either way.
- **Attention.** One `gh_pr_merge_release_held` item (`observed`) while the last day holds an attempt.
- **What it cannot see.** A merge from GitHub's web interface, an auto-merge armed earlier with `gh pr merge --auto`, a session without Lervo's hooks, or a merge inside a script. Branch protection still requires the verification check on those paths.

### A release pull request merges only up to date

Where the fetched base carries the release workflows, the same hook also reads each merged pull request's head ([ADR-0725](../../../decisions/operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 3). `apps/cli/src/checkout-merge-hold.ts` reads it, and `release-merge-window.ts` keeps the window.

- **Which merges.** `gh pr merge` with a number or URL, with a branch, or with nothing (the current branch). Also a `gh api` call that sends a method other than `GET` to `…/pulls/<number>/merge`, as a path or a full URL with or without a query, and a GraphQL `mergePullRequest` mutation, whose pull request the command does not name. After the base and tags, a second fetch brings `refs/pull/<number>/head` or the branch into `refs/lervo/merge-check/<n>`. Only a base with the release workflows is fetched again, so other repositories keep the earlier behavior.
- **A release pull request.** A head that adds, over the fetched base, a `lervo-release[bot]` `chore(cli): prepare release` commit, or a `chore(ade): prepare release` commit by anyone.
- **Behind.** A release pull request whose head does not contain the base is refused with `release_pr_behind`. The refusal names how to bring it up to date: dispatch release preparation for `lervo/release-cli`, dispatch `release-pull-request.yml` for a release inside a feature pull request, or run `gh pr update-branch`. An up-to-date one merges.
- **The window.** That refusal opens a release merge window for that pull request in `lervo/release-merge-window.json` under the clone's common Git directory, which every worktree on the host shares. The record holds `windows`, at most eight, one per release pull request, so the CLI's and the ADE's stay apart. Each holds `schemaVersion`, `pullRequest` (or null), `branch` (when unnumbered), `preparation`, `openedAt`, `expiresAt`, `sessionDigest`, and `agentId` or null. Each refusal of the same pull request moves `expiresAt` to an hour later and records its newest preparation. An up-to-date merge of it records its preparation too, since refreshing a candidate makes a new one. A window stays recorded after it ends, so one pull request holds merges for at most three hours in all; past that, its refusal says so and opens no window. While a window is open and the base does not contain its preparation, a merge is refused with `release_merge_window` unless one of these holds:
  - it names that release pull request, by number or branch;
  - its head is a main guard revert (`revert: undo #<n>, which turned main red` by `github-actions[bot]`);
  - `gh pr view` reports a base other than the checkout's base branch, as for a stacked pull request.

  Only a merge the window would hold asks `gh` for its base. While `refs/lervo/main-red` exists, the window holds nothing, because the release cannot be brought up to date and the revert must merge. A window that does not read holds nothing.

- **Failure meaning.** A merge whose head cannot be fetched or named, a GraphQL merge, a Git read that fails, or a window record that exists but cannot be read or is not one Lervo wrote, is refused with `release_unreadable`; only a missing record means no window. A window that cannot be written is named in the refusal, and the release pull request is refused either way. The window and the refusal record hold no command text, title, or branch.

### Lervo Git hooks

- `lervo upgrade --apply` installs `pre-commit` and `pre-push` in the checkout's Git hooks directory (`git rev-parse --git-path hooks`). That directory is not repository content, and every worktree of the repository shares it. Each install is reported after the fact with its undo.
- Lervo owns only a hook file whose second line names it as Lervo's, and replaces only such a file.
- **A hook of the user's:** when one is at the path, Lervo installs nothing there and neither moves nor wraps it. The checkout relies on the provider hook. The attention report shows `git_hook_skipped_user_owned` with the hook path, and says that a person's commits or pushes in that repository stay unrecorded. Nothing is the owner's to do (`rule_9e8793dd03de606e27251917`).
- **A foreign `core.hooksPath`:** when `core.hooksPath` is set, such as to a husky directory, Lervo installs nothing and the checkout relies on the provider hook alone. The same attention item names the directory with the reason `foreign_hooks_path`.
- **The repository's own hook** ([ADR-0704](../../../decisions/operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md)): once the gate lets the action run, fails open, or is missing, the hook runs the worktree's tracked `.lervo/hooks/pre-commit` or `.lervo/hooks/pre-push` when there is one. It does so only where the repository's Git config sets `lervo.repositoryHooks` to `true`, because checking out a branch, such as someone's pull request, must not run its code; Git never clones hooks for the same reason. Whoever sets the value chooses to run what the checked-out branch holds there. It gets Git's arguments and standard input, and its status decides. A gate that holds the action stops it first, so the repository hook never runs then. A path there that is not an executable file refuses the action and names the path. A repository keeps its own check this way without a hook file of its own in the hooks directory, which would turn Lervo's gate off.
- The hook runs `lervo knowledge gate --action commit|push`. The gate finds the checkout's store and session state through the Lervo workspace binding of the worktree it runs in, and the agent session as described above. Exit status 0 lets the action run. Status 3 holds it, and the hook prints the reason.
- **An owner rule changed without the owner's words:** before anything else, the commit gate holds, with status 3, a commit from an AI's session that adds, changes, or deletes a generated owner rule under `docs/instructions/generated/`, or moves one out of it. An AI's session is one that sets `LERVO_AGENT_ID`, `CLAUDE_CODE_SESSION_ID`, or `CODEX_THREAD_ID`. An owner rule changes only by the owner's words: intake states it, and `lervo knowledge instruction retire` takes it out of force ([durable-instruction intake](../../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#notice-and-undo)). Their commits skip the hook. Lervo's other commits clear those three variables, so the gate sees them as no AI's; a committer address proves nothing, since anyone can set one. A rule file whose staged bytes are those of the commit being merged or cherry-picked (`MERGE_HEAD`, `CHERRY_PICK_HEAD`) is taken as it is and not held, so concluding a merge of a branch that holds an applied rule runs. The reason names both commands and how to leave the file as it was. A person's commit in a plain terminal runs as before.
- **What the gate cannot hold:** a commit made with `--no-verify`, or without the hook, such as with `git commit-tree`; a commit fetched or pulled from another clone; and a session that unsets its variables. Such a change is not put back: the watch that restored it ran inside knowledge publication, which [ADR-0708](../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) removed. Under `store` authority no rule file exists to change, and ADR-0708's step 4 removes this gate with the rule files.
- **No agent session:** a commit or push with no bound agent session, a person's included, is allowed. It is recorded as `knowledge.action.checked` with `actor: unmanaged` and `outcome: allowed`. A person never has to run `lervo knowledge ack`.
- **Fail open:** the hook gives its Lervo call 2 seconds. If `lervo` is missing, fails, or times out, the hook lets the action run. The gate writes its output to a temporary file, not to Git, so a process it leaves behind never keeps Git waiting.
  - A gate that fails itself records `outcome: failed_open` when it can.
  - Otherwise, and whenever the hook could not run the gate, the hook appends `<action> git_hook <UTC time>` to a marker file under the checkout's Git directory (`git rev-parse --git-path lervo/failed-open`). The claim check and the provider hook append their own point the same way. A line from an earlier hook, `<action> <UTC time>`, reads as `git_hook`.
  - The next gate, claim check, or pre-tool hook in that checkout replays the marker. It first renames the marker to a name of its own, so a line a gate appends meanwhile starts a new marker. It then records each line and removes the renamed file. A renamed file a stopped replay left behind is replayed later; each record's identity is its file and line, so nothing is recorded twice.
  - Each line becomes `knowledge.action.checked` at the point the line names, with `actor: unmanaged`, null digests, `outcome: failed_open`, and `versionVerification: unverified`. The gate could not tell whose session ran the action, and nothing was compared.
  - A broken install never blocks a commit. The gate is a backstop, never an admission gate on a person. Only the repository's own hook, which the repository chose to keep, can refuse a commit or push after a failed-open gate.
- **The claim:** a claim check that cannot finish lets the claim proceed, says so on standard error, and records `failed_open` the same way.

Each pair marked "none," `git commit --no-verify`, an unbound agent session, a failed-open hook, a checkout whose hook path holds a hook of the user's, and a checkout whose `core.hooksPath` Lervo does not own run on a possibly stale version. ADR-0687 lists these under Limits.

## Proposals for repository documents

The owner delegated this decision to the product owner, who made it on 2026-11-30: Lervo keeps a fix proposal in the store, the next pull request that touches the document applies it, and Lervo never writes repository bytes on its own.

- A freshness, normalization, or canonicalization proposal is offered when the session's staged change includes the document it is about. The commit gate or the next prompt reads the staged paths, so no pre-edit hook is needed. A proposal is based on the document's committed bytes, so the offer merges base, staged bytes, and proposal three ways ([the store contract](../knowledge-store.md#convergence-under-store-authority)).
- The agent applies the proposal as a separate commit in the same pull request, or declines it with a reason code.
- A proposal left unapplied for 7 days raises `knowledge_proposal_aged` attention.
- Each step is recorded as `knowledge.proposal.recorded`, so check 5 can count proposals offered, applied, declined, and aged.

### The offer

- **Who.** Only an agent session is offered proposals: the agent comes from the session's launch record (`session-agent.ts`), never from the environment alone. A session no record names an agent of is offered nothing, as a person's commit is.
- **When.** Its order beside the other gates is fixed, as theirs is:
  1. At a commit's `PreToolUse`, knowledge delivery and its acknowledgement gate answer first. Only a commit they let run is offered proposals, in the same answer's context.
  2. At a prompt, the turn's context is made first, and the proposals no commit was offered follow it. A turn's end offers none and is never refused for one ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).
- **Base branch.** A proposal belongs to the branch its pull request lands on: the default branch `origin` names (`origin/HEAD`, else `origin/main` or `origin/master`), or `HEAD` in a checkout with no `origin`. It is pending while that branch still holds its base bytes, so it keeps being offered and ages while unapplied there. A checkout whose `origin` names none of those branches never reads its own `HEAD` as the base, because that can be a feature branch: the gate reports `proposal_base_ref_unresolved` as unchecked Lervo debt, and attention reports it too before any gate runs, nothing settles or ages, and `lervo knowledge proposal` refuses with that code until `git remote set-head origin --auto` or a fetch restores the branch.
- **What.** Each pending proposal whose document the pull request touches: a path the branch changed since its merge base with the base branch, or one the index changes now. A change committed in the same command that staged it (`git add X && git commit`, `git commit -a`, `git commit X`) is therefore offered at the next prompt, if not at the commit. A proposal the branch already holds, as itself or as the merge `apply` wrote, is not offered again. The offer merges base, the index's bytes, and the proposal three ways (`git merge-file`). It says whether the merge applies cleanly or conflicts, and names the commands below. `offered` is recorded once per session and proposal content, so it is not offered to that session again. It is recorded only once the text was really shown. A step that fails before that, or a check that runs past its time, records none, so the proposal is shown later.
- **Apply.** `lervo knowledge proposal apply <proposal-id>` merges base, the working tree, and the proposal three ways, and writes the result into the working tree. In the same change it keeps the document's frozen-list line and records the hash of the new bytes above it (schema 2, [migration](migration.md#prettier)). Prettier therefore keeps skipping bytes Lervo reviewed, and the committed bytes still match the proposal. `apply` does not format: that would tie it to each repository's Prettier version and configuration. It commits nothing: the agent commits the result as its own separate commit. A conflict writes nothing, and a deletion leaves the frozen list, because a listed path must exist.
- **Applied.** A gate settles a proposal once the base branch's bytes equal the merge `apply` wrote, or equal the proposal itself because it was applied by hand. A commit only on the pull request's branch settles nothing, so an abandoned pull request takes no proposal with it. The proposal item is removed, and `applied` is recorded in one version, with the base branch's last commit to the document and the session that observed it.
- **Decline.** `lervo knowledge proposal decline <proposal-id> --reason out_of_scope|incorrect|superseded` runs from the agent's session. It removes the item and records `declined` with the reason, in one version. `lervo knowledge proposal list` shows what the store holds, and whether each proposal is pending or aged here.
- **Aged.** After each harvest, the resident records `aged` once per proposal content left pending 7 days or more. Operating attention shows `knowledge_proposal_aged` as Lervo debt, with the count and the oldest proposal's time.
- **Time.** The gate has its own 3 seconds at a commit's `PreToolUse`, apart from knowledge delivery's 3, so both fit the knowledge hook's 10-second provider timeout; at a prompt it has the same 3 seconds, within the time the prompt has left. On a store of 1,000 proposals it took 344 to 663 ms at a host load average of about 8.
- **Unchecked.** The check may not finish: the launch records or the store may not read, the store's writer may be too old to record, Git may fail, the provider reading may fail to classify the tool call (which may have been a commit), or the gate may pass its time. Then nothing is offered and nothing passes as checked. The answer says so, and `knowledge_proposal_unchecked` Lervo debt stays, with its reason and count, until a later check finishes.

## Observing injection and use

- `selected` and `loaded` are what Lervo chose and placed in the hook output.
- `injected` is recorded per rule as `observed` or `unknown` in `knowledge.delivery.observed`. Its only evidence kind is `provider_transcript_match`: the delivered text appears in the provider's own session transcript as context the model received. Output that spilled to a file preview is not injected.
  - Each context delivery whose hook knows the session's transcript waits in the session's delivery state, with the transcript size when the hook answered, at most 16 per session. A denied call's reason is not hook context, so a deny is not observed.
  - After a `Stop`, a detached `observe-knowledge` process reads each waiting session's transcript from that size, at most 16 MiB, and asks the adapter for the hook context the provider recorded as given to the model. Claude Code records it as an `attachment` of type `hook_additional_context`. Hooks never parse transcripts.
  - A loaded rule is `observed` when its full text, as delivered, appears in that context. That is its text without the frontmatter, which an earlier delivery that still carried the frontmatter also contains. A rule whose text changed since, or that the context shows cut short, is `unknown`. A delivery stays waiting until the transcript has grown past it, and below writer schema 19 nothing is recorded.
  - A rule or memory entry found `unknown` leaves the session's delivered set, as "Once per session" describes, so delivery sends it again.
  - One observer runs per checkout at a time, and a session and turn are observed once. A delivery that a hook's state write brings back after it was settled is dropped without a second record. A provider without a knowledge reading, Codex today, queues nothing to observe.
- `used` is recorded only when an acknowledgement's `--applied` list or an action rationale names the rule.
- The used share, `used` over `loaded`, is reported per rule, per repository, and per adapter by `lervo knowledge rules usage`. Every count is of rule loads: one rule delivered in full to one session, counted once however often that session received it. Per rule, that is a count of sessions. `loaded` comes from the `loadedRuleIds` of `knowledge.delivery.recorded`, whose `adapter` names the adapter. `used` comes from the same session's `knowledge.delivery.acknowledged` naming that rule. No action rationale is recorded yet, so acknowledgements are the only evidence.
- Only a session that recorded an acknowledgement shows use or non-use. One that applied no rule still counts. A load in a session that never acknowledged is reported apart as `loadedUnacknowledged` and stays out of the share, so a share is unknown until acknowledgements exist, never zero. A rule named in a session that never loaded it is reported apart and never counts as used. A low share is the signal to change selection, never to add rules.
- Selection orders by used share only once acknowledgements exist to measure it. Until the acknowledgement gate of PR 2b ships, few sessions acknowledge, so most shares are unknown, and delivery orders by weight and scope narrowness alone. Dormancy for a rule or memory that goes unused stays off until Lervo can measure how often a followed rule is also cited ([rule lifecycle](rule-lifecycle.md#measurement)).
