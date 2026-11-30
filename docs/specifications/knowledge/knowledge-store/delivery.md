# Knowledge delivery

Status: `proposed`
As of: 2026-11-30

This page defines how [the knowledge store](../knowledge-store.md) reaches a working agent for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

## Adapter capabilities

Each provider adapter declares two values. Core reads them and never names a provider.

- `contextCharacterLimit`: the largest hook output the provider takes into the model's context whole. Claude declares 9,000 characters, under Claude Code's 10,000-character cap on hook `additionalContext`; longer output is saved to a file and the model sees only a 2,000-character preview.
- `knowledgeChangeDelivery`: `next_tool_call` when the provider has a hook before each tool call, or `consequential_action_only` when it does not.

Juno confirms each adapter's values against the provider's current hook reference before PR 2 merges.

## What is delivered

Every delivery starts with `Lervo knowledge v<n> (sha256:<digest>)`, plus `provisional` or `Hub unreachable since <time>` when they apply.

### Session start

Delivery includes, in this order, while it fits within `contextCharacterLimit`:

1. The version line and any open conflicts, by rule ID and title.
2. Every applicable owner rule, in full.
3. An index of learned skills: name and one-line description.
4. The names and IDs of every rule and skill that did not fit, and the commands that read them: `lervo knowledge rules show <rule-id>` and `lervo knowledge skills show <name>`.

Item 4 is reserved before items 2 and 3 are filled, so the omission list itself always fits. A learned skill can be up to 8,192 bytes, so skill bodies are never delivered at session start.

### Next tool call after a change

When the store version is newer than the version the session last acknowledged, and the adapter declares `next_tool_call`, the next pre-tool hook delivers:

- Added, changed, and removed rule text, with the old text of a changed rule.
- The paths this turn has already written or staged that fall in a changed rule's scope, plus every changed rule without a path scope. This is a candidate list, not a finding.

On Claude, `PreToolUse` context reaches the model together with the result of the tool that triggered the hook. That tool has already run on the old rules. The delivery says so.

The hook's fast path reads only the store's head version and the session's acknowledged version. PR 2 measures its latency on the Mac under the team's normal load before enabling it for every tool. If the 95th percentile exceeds 100 ms, the hook is limited to the tools that write or run commands, and the measured value is recorded in the baseline.

### Acknowledgement

`lervo knowledge ack --version <n> [--applied <rule-id>...]` records that the session saw version `n`. Acknowledging a version with an open conflict acknowledges the published text.

## Enforcement points

The gate compares the session's acknowledged version with the store's latest version, or the provisional version on that host. If the session is behind, the action is refused with the pending change as the reason. A refusal is a deny decision, never injected context, so the action does not run.

| Action                    | Claude, direct terminal                                          | Claude, managed                           | Codex, direct terminal | Codex, managed                                                           |
| ------------------------- | ---------------------------------------------------------------- | ----------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `git commit`              | `PreToolUse` deny on the matched command; Lervo Git `pre-commit` | `PreToolUse` deny; Lervo Git `pre-commit` | Lervo Git `pre-commit` | Lervo Git `pre-commit`                                                   |
| `git push`                | `PreToolUse` deny; Lervo Git `pre-push`                          | `PreToolUse` deny; Lervo Git `pre-push`   | Lervo Git `pre-push`   | Lervo Git `pre-push`                                                     |
| `gh pr merge`             | `PreToolUse` deny                                                | `PreToolUse` deny                         | None                   | Pending Juno: the managed adapter's command approval path, if it has one |
| Assignment or lease claim | The Lervo CLI checks before writing                              | Same                                      | Same                   | Same                                                                     |

Lervo Git hooks:

- Lervo installs them in the checkout's Git hooks directory (`git rev-parse --git-path hooks`), which is not repository content.
- An existing hook there is kept and called first; Lervo never overwrites it.
- When `core.hooksPath` points somewhere Lervo does not own, such as a husky directory, Lervo installs nothing there and the checkout relies on the provider hook alone.
- A Git hook finds its session through the workspace binding of the worktree it runs in. In a checkout with no Lervo workspace binding, it compares against the newest acknowledgement recorded for that checkout.

Each pair marked "None," `git commit --no-verify`, and a checkout whose `core.hooksPath` Lervo does not own runs on a possibly stale version. ADR-0687 lists these under Limits.

## Proposals for repository documents

A freshness or normalization proposal is offered when the session's staged change includes the document it is about. The commit gate or the Stop hook reads the staged paths, so no pre-edit hook is needed and Codex is covered too. The agent applies the proposal as a separate commit in the same pull request, or declines it with a reason that is recorded. A proposal older than 7 days raises `knowledge_proposal_aged` attention.

## Observing injection and use

- `selected` and `loaded` are what Lervo chose and placed in the hook output.
- `injected` is recorded per rule as `observed` or `unknown` in `knowledge.delivery.observed`, and only from adapter evidence that the provider took the text into the model's context. Output that spilled to a file preview is not injected. Juno's answer on each adapter's evidence decides where `observed` is possible.
- `used` is recorded only when an acknowledgement's `--applied` list or an action rationale names the rule.
