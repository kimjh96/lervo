# Knowledge store rollout

Status: `active`
As of: 2026-12-01

This page lists the implementation pull requests for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) and the documents each one updates. [Migration](migration.md) defines what the last steps do.

## Implementation order

Each step is its own pull request, reviewed by Orin, with CLI release intent.

The knowledge records start at event schema 20; schema 19 stays as 0.76.0 shipped it. The schema 20 pull request raises `lervo upgrade`'s writer target to 20 in 0.77.0, after delivery (2a) and observation, so the records begin when every reader of a repository reports 20 ([events](events.md)).

1. The store, versions, single writer, conflict rule, events, `lervo knowledge rules`, `skills`, and `ack`, the authority flag, and the B1, B2, and B5 find fixes.
2. Delivery and enforcement (with Juno), in two pull requests:
   - 2a, delivery: adapter capabilities, the session-start set, the per-session delivered set and its reset on compaction, selection by scope, weight, and relevance within the budgets, `omittedRules`, the pre-tool hook on the first read and before a commit, push, merge, or claim, the once-per-scope deny, the same selection over a repository's rule files while its authority is `repository`, the used share per rule, repository, and adapter, and the B3 and B5 omission tests.
   - 2b, enforcement: change delivery at the next tool call with its latency measurement, the acknowledgement gate, the Git hooks, and the Codex `.codex/hooks.json` entry.
3. The Hub writer, read-only replicas, the 15-second heartbeat and reachability, the write outbox for held rules and messages, causal request chains, and history merging. The Hub keeps the read contract that events are checked by their envelope only: it does not run received knowledge events through the append path's payload check (`sanitizeEventPayload`) again, so a host on an earlier release never refuses a payload field or item kind a later release added. Hosts that join a Hub have no lowest version, because local execution works without a Hub.
4. Writers made authority-aware: intake, canonicalization, normalization, freshness proposals, and practice, each routed by `knowledgeOwnerWriteRoute`, which PR 1 adds; a held route queues the rule with `knowledge_writer_upgrade_pending` attention. Capacity parking removed.
5. The `lervo upgrade` knowledge-store step: plan, apply, verify, restore, history import, the alias table, store export and import, the empty-store notice in the CLI and the ADE, store-mode CI lint, the frozen list, and B4.
6. Publication, its release holds, and base catch-up removed, after all seven repositories are at `store` authority.

They ship in the CLI release after 0.75.3, not in 0.75.2. Then Sena runs the migration and one cleanup pull request per repository, lervo first.

## Documents to update

Each pull request updates what it makes true:

- [Repository knowledge compilation](../../../specs/repository-knowledge-compilation.md) and its [exchange section](../../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange), including completion criterion 10.
- [Cross-host ownership](../../../specs/background-knowledge-convergence/runtime/ownership-and-activation/cross-host-ownership.md).
- [The knowledge pipeline](../../../architecture/repository-knowledge/knowledge-pipeline.md).
- [Storage authority](../../../architecture/system/project-and-storage/storage-authority.md).
- AGENTS.md, in the lervo cleanup pull request:
  - Invariant 4, with the text in ADR-0687.
  - The change-contract line "run `lervo migrate knowledge`, then `lervo knowledge lint`": `lervo knowledge lint` keeps working in store mode; `migrate knowledge` stops writing repository knowledge files.
  - The bootstrap line on `lervo knowledge instruction intake`: intake writes to the store.
  - "Follow every applied rule under `docs/instructions/generated/`" becomes "Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`."

## Review conditions

Orin approved ADR-0687 on 2026-11-30 with four conditions that the implementation pull requests must meet and test:

1. **PR 2 and PR 3:** while the Hub is unreachable, the gate still compares the session's acknowledgement with the replica's last rule-set digest and holds a session that has not acknowledged it; only the Hub's newer state is `unverified`.
2. **PR 2:** a Codex worktree whose hook trust would need the owner's approval per path stays `consequential_action_only`; Lervo does not ask.
3. **PR 1 and PR 3:** a request whose predecessor in `afterRequestIds` was not applied is compared without that predecessor.
4. **PR 2:** a failed-open hook that cannot write its event leaves a marker under the Git directory, and the next Lervo call records it.
