# ADR-0673: Make the ADE the reference surface and remove Discord

Status: `accepted`
Decision date: 2026-11-29
Supersedes, fully or in the named part:

- The Discord reference product: ADR-0417; in the named part: ADR-0452 (Discord as a channel of the organization), ADR-0455 (the Discord runtime and its ratchet entries), ADR-0613 (the future first-party surface that would replace or coexist with Discord).
- The Node-hosted Discord conversation service: ADR-0381, ADR-0382, ADR-0383, ADR-0384, ADR-0387, ADR-0388, ADR-0389, ADR-0391, ADR-0392, ADR-0394, ADR-0395, ADR-0408, ADR-0415, ADR-0419, ADR-0420, ADR-0421, ADR-0424, ADR-0425, ADR-0428, ADR-0442, ADR-0629; in the named part: ADR-0048 (the Discord adapter), ADR-0049 (conversation deployment composition in the Node), ADR-0386 (Discord identities of hired agents), ADR-0393 (Discord effects), ADR-0401 (the Discord surface of supervision intake), ADR-0410 (natural goal intake in a Discord conversation), ADR-0418 (the Discord decision thread), ADR-0423 (the installed Discord speaker binding), ADR-0441 (Node conversations), ADR-0454 (rooms of Discord responders), ADR-0459 and ADR-0460 (Discord as a channel), ADR-0501 (Discord as a surface of context quality).

Related: [ADR-0560](../../foundation/0560-remove-unused-subsystems-to-harden-the-core.md), [ADR-0637](0637-build-projects-agents-and-conversations-in-the-ade-on-the-core.md), [ADR-0644](../../coordination/conversations/agent-organization/0644-keep-agent-coordination-in-conversations.md), [ADR-0488](../../operations/services/0488-point-node-configurations-at-one-current-cli.md)

## Context

ADR-0417 made Discord the installed reference product surface: a Lervo-owned capability was complete only after a real installed Discord journey passed. ADR-0613 planned a first-party surface that would replace or coexist with Discord through the same contracts.

That surface now exists. The Lervo ADE hosts the provider CLIs, starts work from an instruction, and since ADR-0637 and ADR-0644 holds projects, hired agents, conversations, mentions, and sub-conversations on the core. The owner works in the ADE, and its conversations do not pass through the Node runtime.

Discord took a large share of the code without serving that work. In `apps/node-runtime`, 47 modules are named for Discord, and another 79 run only because a Discord deployment composes them: the read and repository-work responders, turn ownership, deliberation and discussion runtimes, intent resolution, result publication, and the knowledge-review and source-manifest modules under them. `packages/adapter-discord`, `packages/discord-gateway`, the Discord ingress in `apps/conversation`, and the delivery-reconciliation scripts in `scripts/distribution` exist only for Discord. A Node configuration has no other conversation platform: `discordConversation` and `discordConversations` are its only conversation keys.

On 2026-11-29 the owner approved removing the Discord adapter and making the ADE the reference product surface (plan item `pli_cceba8019448c927873bc82d`).

## Decision

### The ADE is the reference surface

The Lervo ADE is Lervo's reference product surface. A Lervo-owned capability that has a user-facing part is complete when its core contract passes and a real installed ADE journey shows it on the owner's Mac and in the ADE workflow on Linux CI, under the increment rules of the [ADE roadmap](../../../roadmap/ade.md). The terminal entrypoints stay supported surfaces over the same core.

The core stays headless. The ADE renders and collects intent; it owns no repository, work, conversation, knowledge, approval, verification, or completion authority. Another surface may come later and reuses the same core commands without a second authority. No surface is promised to replace or coexist with Discord.

### Remove Discord and the conversation service only it fed

| Removed                                   | Packages and modules                                                                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Discord adapter and gateway           | `packages/adapter-discord`, `packages/discord-gateway`                                                                                                                                                                                                        |
| The Node-hosted Discord conversation      | Every `apps/node-runtime/src/discord-*` module, `deployment-conversation.ts`, `supervision-discord-request-provenance.ts`, `product-owner-supervision-policy.ts`, the `lervo-node discord-workforce-reconcile` route, and the Discord configuration keys      |
| The conversation modules only Discord ran | The `conversation-*` and `repository-work-*` modules of `apps/node-runtime` that are unreachable from the Node entrypoints once the Discord deployment is gone, including the conversation knowledge-review modules that only tests reached, with their tests |
| The conversation application              | `apps/conversation` (`@lervo/conversation-app`). Its operation drain, which work admission and remote commands still use, moves to `apps/node-runtime/src/operation-drain.ts` as `OperationDrain`                                                             |
| Packages left without an importer         | `packages/conversation-platform`, `packages/conversation-platform-sqlite`                                                                                                                                                                                     |
| Delivery reconciliation tooling           | `scripts/distribution/reconcile-discord-delivery.mjs`, its libraries, the Discord channel-binding transition, and their tests                                                                                                                                 |
| The Discord deployment binding in the CLI | `lervo organization bind-runtime`, `bindAgentOrganizationRuntime`, and `apps/cli/src/agent-organization-deployment-binding.ts`. `lervo organization bind-team` binds a team without a Node configuration                                                      |

Kept, with reason:

- Event types and schema entries in `packages/schemas` and the event contract, including the conversation and Discord families. Hosts and the Hub keep reading stored events of every type, and older and newer peers stay compatible. No stored event is rewritten.
- Stored supervision requests whose source is `discord`. They stay readable, but a supervision bound to one is held; see [Stored Discord requests](#stored-discord-requests).
- Hired agents, roles, the workforce registry, organization teams, managed deliberation through `lervo deliberation`, outcome supervision through `lervo-node supervise`, remote commands, Hub sync, and repository replicas. Each has an invoker that is not Discord.
- `packages/interaction-sqlite`, `packages/conversation-deliberation-sqlite`, the conversation deliberation adapters in `apps/cli/src/conversation-deliberation-*`, and the optional conversation delivery ports of outcome supervision. No production path reaches them after this removal, but supervision and managed-deliberation tests use them as fixtures. Removing them means rewriting those tests against `lervo deliberation` and the local supervision path, which is the one bounded follow-up of this decision.
- Conversation data directories that a Node wrote under its data directory. Lervo stops reading them and does not delete them; see [Manual cleanup after release](#manual-cleanup-after-release).

### A Node configuration that still names Discord

Two product decisions govern a configuration that still holds `discordConversation`, `discordConversations`, or `outcomeSupervision.resultOrigin`:

- **The Node never refuses to start because of these fields.**
- **`lervo upgrade` never deletes them.** No Lervo path deletes or rewrites a stored configuration or token file.

Leftover Discord keys stay in place with a warning. Neither Lervo nor an operator procedure edits a running Node's configuration. Editing a running Node's configuration breaks the work-admission configuration digest (ADR-0489), and the next `lervo upgrade` fence then fails with `service_upgrade_config_mismatch`. No stopped-Node edit path is built for this decision, and none is planned.

The configuration parse that the Node and every CLI reader share drops the three keys before the exact-key check and supervision parsing run, and returns the names of the dropped keys. A key whose value is `null` counts as set; three WSL configurations hold `"discordConversation": null`. Because the parse drops the keys, fleet apply, status, service tool directories, and the event-reader inventory accept such a configuration. The parse itself writes nothing, so `lervo upgrade` and fleet commands print no Node warning.

Every path that rewrites a Node configuration builds its candidate from the original JSON, never from the parse result: the ADR-0488 executable migration, the Node runtime path rewrite, and the checkout move of ADR-0672. The executable migration leaves every value under the three keys untouched, so the keys keep their bytes and the guarded service transition's deep-equality check passes.

Only the Node start path, a run or `--check-config`, writes the warning, once per start:

- **Code:** `node_config_discord_ignored`.
- **Where:** one line in the Node runtime's startup diagnostics on standard error, `Lervo Node warning: <JSON>` followed by the guidance. No event is written.
- **Fields:** `code`; `keys`, whichever of `discordConversation`, `discordConversations`, `speaker.webhooks`, `administration.webhookCredentialDirectory`, and `outcomeSupervision.resultOrigin` are present, in that order; `entryCount`, the number of `discordConversations[]` entries, 0 without that array. No path is written, the configuration file included.
- **Guidance:** "These fields are ignored and have no effect. Remove them only while the Node is stopped. Cleaning up the token files is the operator's choice." It names no command. "While the Node is stopped" excludes a `lervo upgrade` service transition in progress: its frozen work scope refuses a changed configuration digest ("A frozen Node cannot change its configuration binding."), so the file must not change until the transition completes or is restored.
- **Privacy:** never a bot token or its file path, a webhook URL or ID, a guild or channel ID, or any other secret value.
- **Failure:** none. It is a notice: Node status and exit code do not change. The Node runs as if the keys were absent, opens no Discord connection, and reads no Discord token. The warning ends once the keys are gone from the file.

The field list and the warning live in `apps/node-runtime/src/discord-config-removal.ts`.

Considered and rejected: refusing to start with a dedicated error code. All six running Nodes read their configurations under `~/.local/share/lervo/acceptance-canary/`, outside the registered Node fleet (checked on WSL on 2026-11-29), so a refusal would stop each one at its next restart. A stale configuration must never stop a Node. Deleting the keys during `lervo upgrade` was rejected for the same reason Lervo deletes nothing on its own.

### Stored Discord requests

A supervision whose bound request has `source: "discord"` is held. One live case existed on 2026-11-29: WSL axli `supervision.discord.axli.standing` (`wks_e11a82c6099d`, active). The gate runs at the same stage as the bound-request presence check: inside the owner lease before pending result delivery runs, and before a cycle reads its snapshot. A gate only in owner reasoning would still let an already-pending plan dispatch.

- The gate throws `supervision_request_surface_removed`. Supervision health becomes `dormant` with `request_surface_removed`, which the Node aggregate and installed readiness accept, and the journal records `Lervo supervision held (supervision_request_surface_removed): <supervisionId> …` once per binding, not once per cycle.
- The held owner makes no reasoning turn, no effect, no dispatch, and no result delivery. It does not escalate: escalation is an owner-reasoning operation that calls the provider and sends a request to another project.
- A stored request origin no longer supplies a publication origin; only configuration could, and configuration no longer carries one.
- Whether such a standing supervision continues through a successor binding with a `local` request or stops is a product decision outside this change.

### Manual cleanup after release

Lervo deletes nothing. After the release, an operator cleans up only configurations no running Node reads, by hand: whole-file backups with the same permissions kept for 7 days, the target list with backup paths and hashes sent to the adversarial reviewer before each removal, token files moved to quarantine rather than deleted, a final review before deletion, and the list of bot tokens the owner must revoke. [Discord key cleanup after removal](../../../distribution/node-runtime-distribution/discord-key-cleanup.md) holds the steps.

## Consequences

- The completion rule of [the vision](../../../product/vision.md) names the ADE, and the [product-surfaces specification](../../../specifications/execution/product-surfaces.md) describes the ADE as the reference surface. The Discord acceptance specification and the Discord-first roadmap are retired.
- Discord stops working for the hosts that ran it. The Discord bot of each such Node goes silent after the upgrade.
- `pnpm architecture:check` keeps the platform-boundary ratchet. Discord now has no adapter package, so only `discord-*` files may name it. The baseline drops from the files that named it before this decision to the few supervision and storage lines that still read stored Discord-sourced records, and any new mention still fails the check.
- The ADE drops its tool-line message for `lervo organization bind-runtime`, because the session-host command list must equal the CLI usage catalog.
- Commands named above stop existing. A later surface that needs Node-hosted conversation reintroduces it through a new decision tied to an observed need. Git history keeps every removed byte, so a removal can be reverted.
- Document normalization records that name deleted documents stay in `.lervo/knowledge/document-normalizations/`, as under ADR-0560.

## Verification

- `pnpm typecheck`, `pnpm quality:check`, `pnpm architecture:check`, `pnpm docs:check`, the provider adapter contract tests, and the relevant package tests pass on the pull request.
- An import scan finds no reference to a removed package or module.
- A test runs `--check-config` on each shape of the Discord keys (a single deployment, a `null` value, an array, and either with webhook speakers): exit 0, exactly one `node_config_discord_ignored` line with the fields and guidance above, and none of the planted token, webhook URL, guild, channel, or token file path in any output.
- A test runs the executable migration on a configuration that still holds every Discord shape, finds the keys byte for byte in the candidate, and applies and restores it through the guarded transition. A candidate that deletes a Discord key is rejected.
- A test runs several owner cycles on a stored `discord` request and finds zero provider calls and no new decision, supersession, or effect event, while a `local` request in the same setup proposes. A startup test finds `dormant` with `request_surface_removed` and one journal line for the binding.
- The Node distribution smoke starts a configuration that still names Discord and finds the warning.
