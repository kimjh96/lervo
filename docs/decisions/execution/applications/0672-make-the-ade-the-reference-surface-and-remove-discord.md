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

| Removed                                   | Packages and modules                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The Discord adapter and gateway           | `packages/adapter-discord`, `packages/discord-gateway`                                                                                                                                                                                                                         |
| The Node-hosted Discord conversation      | Every `apps/node-runtime/src/discord-*` module, `deployment-conversation.ts`, `supervision-discord-request-provenance.ts`, the `lervo-node discord-workforce-reconcile` route, and the Discord configuration keys                                                              |
| The conversation modules only Discord ran | The `conversation-*` modules of `apps/node-runtime` that become unreachable from the Node entrypoints once the Discord deployment is gone, with their tests                                                                                                                    |
| The Discord ingress                       | `apps/conversation/src/discord-*` and the Discord integration in its built-in integrations                                                                                                                                                                                    |
| Delivery reconciliation tooling           | `scripts/distribution/reconcile-discord-delivery.mjs`, its libraries, the Discord channel-binding transition, and their tests                                                                                                                                                  |
| The Discord deployment binding in the CLI | `bindDiscordAgentDeployment` and the deployment checks in `apps/cli/src/agent-organization-runtime-binding.ts`; `apps/cli/src/agent-organization-deployment-binding.ts`                                                                                                       |
| Packages left without an importer         | Each workspace package that no remaining production module imports after the parts above are gone; the pull request that applies this decision lists them                                                                                                                    |

Kept, with reason:

- Event types and schema entries in `packages/schemas` and the event contract, including the conversation and Discord families. Hosts and the Hub keep reading stored events of every type, and older and newer peers stay compatible. No stored event is rewritten.
- Stored supervision requests whose source is `discord`. They stay readable. Without the Discord interaction store, such a request carries no verified requester provenance and no conversation context. Supervision already handles that case fail-closed: it never treats a missing proof as a human request.
- Hired agents, roles, the workforce registry, organization teams, managed deliberation through `lervo deliberation`, outcome supervision through `lervo-node supervise`, remote commands, Hub sync, and repository replicas. Each has an invoker that is not Discord.
- Conversation data directories that a Node wrote under its data directory. Lervo stops reading them and does not delete them. Removing them and any Discord bot or webhook token from host secrets is a separate operator step after this removal ships.

### A Node configuration that still names Discord

`lervo upgrade` migrates the configuration. Its Node stage already plans and applies Node configuration rewrites under ADR-0488. It now also removes `discordConversation`, `discordConversations`, and `outcomeSupervision.resultOrigin`, the supervision field that names a Discord result destination. The stage reports their key paths as `removedFields`. The guarded service transition writes the migrated file while the Node is stopped and keeps the original bytes in the stage's owner-only backup, so the change is reversible. After the upgrade, the Node starts from a configuration without Discord.

A Node runtime that reads a configuration with any of these keys refuses to start with `discord_config_removed`:

| Field    | Meaning                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code     | `discord_config_removed`, a `NodeRuntimeError` code                                                                                                                                         |
| Message  | Names the removed key paths and the recovery: run `lervo upgrade`, which removes them and keeps a backup, or delete the keys by hand                                                        |
| Privacy  | Key paths only. It never includes a value, token file path, guild, channel, or participant identifier                                                                                       |
| Failure  | The configuration names the removed Discord surface. The Node opened no store, started no service, and changed no state. It is not a damaged or unsafe configuration, so `invalid_config` does not apply |
| Recovery | `lervo upgrade`, then start the Node again. The keys have no replacement                                                                                                                    |

The code exists so that an operator who skips the upgrade learns the exact step, and the generic exact-key check does not report the keys as unknown.

## Consequences

- The completion rule of [the vision](../../../product/vision.md) names the ADE, and the [product-surfaces specification](../../../specifications/execution/product-surfaces.md) describes the ADE as the reference surface. The Discord acceptance specification and the Discord-first roadmap are retired.
- Discord stops working for the hosts that ran it. The Discord bot of each such Node goes silent after the upgrade.
- `pnpm architecture:check` keeps the platform-boundary ratchet. Its baseline loses the Discord entries, and a new platform import still fails the check.
- Commands named above stop existing. A later surface that needs Node-hosted conversation reintroduces it through a new decision tied to an observed need. Git history keeps every removed byte, so a removal can be reverted.
- Document normalization records that name deleted documents stay in `.lervo/knowledge/document-normalizations/`, as under ADR-0560.

## Verification

- `pnpm typecheck`, `pnpm quality:check`, `pnpm architecture:check`, `pnpm docs:check`, the provider adapter contract tests, and the relevant package tests pass on the pull request.
- An import scan finds no reference to a removed package or module.
- A test parses a configuration with each Discord key and expects `discord_config_removed`. Another plans the `lervo upgrade` migration of such a configuration, expects the keys in `removedFields`, and starts a Node from the migrated bytes.
