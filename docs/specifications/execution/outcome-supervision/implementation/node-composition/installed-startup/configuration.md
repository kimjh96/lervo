# Installed supervision configuration

Node configuration may include one `outcomeSupervision` object with required `runtimeReadiness`, `ownerReasoning`, and `managedExecution` fields, and exactly one of `binding` or `standing`. Both or neither of `binding` and `standing` reject startup.

`binding` names an already installed supervision ID, workstream, owner, and mandate hash. Configuration selects that exact authority; it cannot install a mandate, approve a plan, or widen scope.

`standing` has the same shape but names a standing lineage root. The runtime verifies every recorded successor derivation from that root and opens the latest successor goal. Intake may start the next goal under the root mandate's reviewed `successorAuthority` ([ADR-0405](../../../../../../decisions/execution/orchestration/governed-work/0405-standing-supervision-lineage.md)).

Trusted readiness configuration supplies:

- Explicit provider executables and stored-login directories.
- Required verification pins and tools.
- The isolated worker workspace parent, base commit, and integration target digest.

Managed execution selects absolute Node and CLI bundle paths. Owner reasoning selects Codex or Claude, an optional model, and a positive bounded token reservation.

Secrets are excluded; stored credentials remain behind the existing owner-only login boundary. Unknown fields, invalid coordinates, missing required provider material, or absent workspace configuration reject startup.

[ADR-0673](../../../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed `resultOrigin` and the Discord deployments that a product owner was resolved against. A Node ignores `resultOrigin`, `discordConversation`, or `discordConversations` when a configuration still sets them and warns with `node_config_discord_ignored`. No Lervo path, `lervo upgrade` included, deletes or rewrites those keys.
