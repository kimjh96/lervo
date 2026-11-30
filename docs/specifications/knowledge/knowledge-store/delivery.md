# Knowledge delivery

Status: `active`
As of: 2026-11-30

This page defines how [the knowledge store](../knowledge-store.md) reaches a working agent for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

## Capabilities

Core reads two values and never names a provider.

- `contextCharacterLimit`, declared by each adapter: the largest hook output the provider takes into the model's context whole. Claude declares 9,000 characters, under Claude Code's 10,000-character cap on hook `additionalContext`; longer output is saved to a file and the model sees only a 2,000-character preview.
- `knowledgeChangeDelivery`, set per session: `next_tool_call` only after Lervo has observed that session's pre-tool hook run, otherwise `consequential_action_only`.

Change delivery is per session, not per provider, because the hook is not always there:

- Codex supports `PreToolUse` with `deny`, but only with a `.codex/hooks.json` entry and Codex's per-path hook trust. No `~/.lervo/workspaces/...` path is trusted today. PR 2 adds the entry. Lervo worktrees are new paths each time, so if trust needs the owner's approval per path, Lervo does not ask: those sessions stay `consequential_action_only`, because asking for every worktree would interrupt the owner's work (`rule_304aa2496fe08f7935fb1c8c`).
- The hosted and managed Codex adapters run with `hooks: false`, so their sessions are `consequential_action_only`.
- The hosted Claude matcher covers `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, and `Bash`. A change waits for the next of those tools. `Bash` covers `git` and `gh`.

## What is delivered

Every delivery starts with `Lervo knowledge v<n> (sha256:<digest>)`, plus `Hub unreachable since <time>` when it applies. Between migration apply and the cleanup pull request merging, it also says: "The files under `docs/instructions/generated/` are stale; read rules with `lervo knowledge rules`."

### Session start

Delivery includes, in this order, while it fits within `contextCharacterLimit`:

1. The version line and any open conflicts, by rule ID and title.
2. Every applicable owner rule, in full.
3. An index of learned skills: name and one-line description.
4. The names and IDs of every rule and skill that did not fit, and the commands that read them: `lervo knowledge rules show <rule-id>` and `lervo knowledge skills show <name>`.

Item 4 is reserved before items 2 and 3 are filled, so the omission list itself always fits. A learned skill can be up to 8,192 bytes, so skill bodies are never delivered at session start.

### Next tool call after a change

When the session's acknowledged rule-set digest differs from the current one, and the session is `next_tool_call`, the next pre-tool hook delivers:

- Added, changed, and removed rule text, with the old text of a changed rule.
- The paths this turn has already written or staged that fall in a changed rule's scope, plus every changed rule without a path scope. This is a candidate list, not a finding.

For Claude and Codex alike, `PreToolUse` context reaches the model together with the result of the tool that triggered the hook. That tool has already run on the old rules. The delivery says so.

The hook's fast path reads only the store's current rule-set digest and the session's acknowledged one. PR 2 measures its latency on the Mac under the team's normal load before enabling it for every tool. If the 95th percentile exceeds 100 ms, the hook is limited to the tools that write or run commands, and the measured value is recorded in the baseline.

### Acknowledgement

`lervo knowledge ack --version <n> [--applied <rule-id>...]` records that the session saw version `n` and its rule-set digest: the hash of the applicable owner rules' text. Every later comparison uses the digest, not the version number. A version that changes only rebuildable items, or a reconnect that republishes the same rule text under a new number, holds nothing. Acknowledging a version with an open conflict acknowledges the published text.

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

- A freshness or normalization proposal is offered when the session's staged change includes the document it is about. The commit gate or the Stop hook reads the staged paths, so no pre-edit hook is needed.
- The agent applies the proposal as a separate commit in the same pull request, or declines it with a reason code.
- A proposal left unapplied for 7 days raises `knowledge_proposal_aged` attention.
- Each step is recorded as `knowledge.proposal.recorded`, so check 5 can count proposals offered, applied, declined, and aged.

## Observing injection and use

- `selected` and `loaded` are what Lervo chose and placed in the hook output.
- `injected` is recorded per rule as `observed` or `unknown` in `knowledge.delivery.observed`. Its only evidence kind is `provider_transcript_match`: the delivered text appears in the provider's own session transcript as context the model received. Output that spilled to a file preview is not injected.
- `used` is recorded only when an acknowledgement's `--applied` list or an action rationale names the rule.
