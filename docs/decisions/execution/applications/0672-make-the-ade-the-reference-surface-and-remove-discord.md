# ADR-0672: Make the ADE the reference surface and remove Discord

Status: `accepted`
Decision date: 2026-11-29
Supersedes, fully or in the named part:

- The Discord reference product: ADR-0417; in the named part: ADR-0452 (Discord as a channel of the organization), ADR-0455 (the Discord runtime and its ratchet entries), ADR-0613 (the future first-party surface that would replace or coexist with Discord).
- The Node-hosted Discord conversation service: ADR-0381, ADR-0382, ADR-0383, ADR-0384, ADR-0387, ADR-0388, ADR-0389, ADR-0391, ADR-0392, ADR-0394, ADR-0395, ADR-0408, ADR-0415, ADR-0419, ADR-0420, ADR-0421, ADR-0424, ADR-0428, ADR-0442, ADR-0629; in the named part: ADR-0048 (the Discord adapter), ADR-0049 (conversation deployment composition in the Node), ADR-0386 (Discord identities of hired agents), ADR-0393 (Discord effects), ADR-0401 (the Discord surface of supervision intake), ADR-0410 (natural goal intake in a Discord conversation), ADR-0418 (the Discord decision thread), ADR-0423 (the installed Discord speaker binding), ADR-0441 (Node conversations), ADR-0454 (rooms of Discord responders), ADR-0459 and ADR-0460 (Discord as a channel), ADR-0501 (Discord as a surface of context quality).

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
- Stored supervision requests whose source is `discord`. They stay readable. Without the Discord interaction store, such a request carries no verified requester provenance and no conversation context. Supervision already handles that case fail-closed: it never treats a missing proof as a human request.
- Hired agents, roles, the workforce registry, organization teams, managed deliberation through `lervo deliberation`, outcome supervision through `lervo-node supervise`, remote commands, Hub sync, and repository replicas. Each has an invoker that is not Discord.
- `packages/interaction-sqlite`, `packages/conversation-deliberation-sqlite`, the conversation deliberation adapters in `apps/cli/src/conversation-deliberation-*`, and the optional conversation delivery ports of outcome supervision. No production path reaches them after this removal, but supervision and managed-deliberation tests use them as fixtures. Removing them means rewriting those tests against `lervo deliberation` and the local supervision path, which is the one bounded follow-up of this decision.
- Conversation data directories that a Node wrote under its data directory. Lervo stops reading them and does not delete them. Removing them and any Discord bot or webhook token from host secrets is a separate operator step after this removal ships.

### A Node configuration that still names Discord

`lervo upgrade` migrates the configuration. Its Node stage already plans and applies Node configuration rewrites under ADR-0488. It now also removes `discordConversation`, `discordConversations`, and `outcomeSupervision.resultOrigin`, the supervision field that names a Discord result destination. The stage reports their key paths as `removedFields`, and a plan that only removes fields needs no installed CLI. The guarded service transition accepts that deletion as a reviewed change, alone or with the ADR-0488 path rewrites. It writes the migrated file while the Node is stopped and keeps the original bytes in the stage's owner-only backup, so the change is reversible. After the upgrade, the Node starts from a configuration without Discord.

A Node that still reads any of these keys is not refused. It ignores them, starts normally, and writes one warning per start. On 2026-11-29 the running WSL Nodes read configurations outside the registered Node fleet, under `~/.local/share/lervo/acceptance-canary/` and `~/.config/lervo/nodes/`. `lervo upgrade` does not migrate those files, and a refusal would stop each Node at its next restart. Every CLI reader of a Node configuration parses it the same way, so the upgrade never stops on the keys it is about to remove. This change never deletes or edits a stored configuration or token; the operator cleans them up after the release.

| Field    | Meaning                                                                                                                                                                                                                                                                                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code     | `node_config_discord_ignored`                                                                                                                                                                                                                                                                                                                                         |
| Where    | One line in the Node runtime's startup diagnostics on standard error, `Lervo Node warning: <JSON>`, each time the Node or `--check-config` loads the file. No event is written                                                                                                                                                                                        |
| Fields   | `code`; `configPath`, the configuration file itself, which is not a secret; `keys`, whichever of `discordConversation`, `discordConversations`, `speaker.webhooks`, `administration.webhookCredentialDirectory`, and `outcomeSupervision.resultOrigin` are present, in that order; `entryCount`, the number of `discordConversations[]` entries, 0 without that array |
| Privacy  | Never a bot token or its file path, a webhook URL or ID, a guild or channel ID, or any other secret value                                                                                                                                                                                                                                                             |
| Failure  | None. It is a notice: Node status and exit code do not change. The Node runs as if the keys were absent, opens no Discord connection, and reads no Discord token                                                                                                                                                                                                      |
| Recovery | `lervo upgrade` for a registered Node, or a backed-up manual removal of the keys. The keys have no replacement, and the warning stops once they are gone                                                                                                                                                                                                              |

The field list and the warning live in `apps/node-runtime/src/discord-config-removal.ts`.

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
- A test parses each shape of the Discord keys (a single deployment, an array, webhook speakers, and `resultOrigin`), expects the configuration without them, and runs `--check-config` on each: exit 0, exactly one `node_config_discord_ignored` line with the fields above, and none of the planted token, webhook URL, guild, channel, or token file path in any output. Another plans the `lervo upgrade` migration of such a configuration and expects the keys in `removedFields`. The guarded transition test applies and restores the deletion, and the Node distribution smoke starts a configuration that still names Discord and finds the warning.
