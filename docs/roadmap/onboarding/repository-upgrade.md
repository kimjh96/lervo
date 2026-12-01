# Repository upgrade orchestration

Status: `complete`
Completed: 2026-08-25

## Outcome

After installing the intended CLI release, an agent can inspect and apply an existing repository's Lervo upgrade with `lervo upgrade`. One content-bound plan coordinates capability migration, generated-only knowledge convergence, lint, terminal-runtime refresh, and transactional payload reconciliation for a registered repository Node.

The completion date records the original orchestration milestone. Later amendments below define additional requirements; source-test references do not establish installed fleet acceptance. The [fleet continuity acceptance](../knowledge/autonomous-background-convergence/acceptance/integration/fleet-continuity.md) retains its open installed gates. ADR-0484 separately requires an installed upgrade during active normalization, with an observed wait followed by a completed receipt and no resident knowledge commit between the plan check and the last stage.

## Completion criteria

- Read-only planning binds the physical repository, project, CLI build, and exact current inner plans.
- Apply takes no approval ([ADR-0561](../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)). Each stage plans again and compares before it writes, so a stale stage refuses instead of applying. Generated and Lervo-owned changes apply directly. A reviewed knowledge plan applies after a fresh no-capability cross-check agrees and lands as a `Lervo Knowledge` commit. Provider hook files are backed up, applied, verified current, and restored on failure. The receipt's `notices` name each change and its undo. `--approval` and `--approve-role-binding` fail with one line naming the undo path.
- Built-in and repository-defined agent and assignment refreshes advance revisions and record canonical events with the previous binding; the role source stays unchanged. Repository roles are reported as `repositoryRoleRefreshes`.
- A stage Lervo cannot finish is `lervo_debt`, never owner work: a reviewed plan whose cross-check disagreed stays held until its plan changes, and one no admitted provider could check waits for a provider. Each held stage appears as a `held_effect` attention item with its age.
- Loose skills migrate before knowledge. Generated AGENTS routes include portable skills on first materialization.
- Registered Node services compare content-addressed payload identity, not semantic version alone, and reuse existing owner-only configuration without exposing it.
- Same-version rebuilt Node payloads upgrade transactionally. Fleet registry commit requires complete readiness or three fresh Hub-unavailable-only `offline_ready` observations.
- A replacement accepts a non-delivery condition only when it is unchanged from the predecessor's baseline, such as supervision attention that awaits an owner decision. The receipt lists it in `carriedConditions`. The readiness window extends with startup progress up to 600 seconds. A timeout names the blocking component, and a failed recovery keeps that detail. An exact deployment with only such conditions plans as `current/exact_runtime_deployed_runtime_attention` ([ADR-0475](../../decisions/operations/services/0475-judge-node-replacement-readiness-by-regression.md)).
- A Node publishes component readiness without waiting for cache warm-ups. The managed-conversation knowledge index builds after readiness settles. While `starting`, the Node refreshes `updatedAt` every five seconds, and readiness counts that heartbeat from the first starting process as progress, still bounded at 600 seconds ([ADR-0480](../../decisions/operations/services/0480-defer-node-cache-warmups-past-readiness.md)).
- An exact installed Node left inactive by a failed stop can resume a guarded upgrade from its prior matching work-admission scope only after stable inactivity and zero live claims. Graceful stop retains that scope, so re-applying after an interrupted launchd upgrade does not fail as `service_upgrade_fence_invalid`. Unregistered Nodes remain blocked.
- Knowledge lint succeeds after every applied repository upgrade.
- An apply holds the background resident's host-wide full-cycle admission from before recreating the plan for the approval check until its last stage ends, whether apply succeeds or fails. It waits at most 15 minutes for a running cycle; timeout applies nothing. While held, no resident full cycle on that host starts, including its discovery, materialization, and knowledge commit. Publication, continuity reconciliation, materialization by another host process, replica changes, and user edits remain outside this exclusion. Marker settlement and scan retries handle those collisions; scans attempt capture at most three times before reporting persistent source changes.
- `lervo upgrade --apply` acquires the admission, plans, and applies that plan in one window ([ADR-0487](../../decisions/operations/services/0487-plan-and-apply-approval-free-upgrades-in-one-exclusive-window.md), ADR-0561). `--safe` stays accepted as the same apply.
- Background knowledge materialization owned by a running process delays planning and every knowledge step for at most 15 minutes instead of failing the upgrade. An expired wait names the owner. Only an interrupted marker fails at once with the recovery command ([ADR-0484](../../decisions/operations/services/0484-keep-upgrades-exclusive-with-background-knowledge-work.md)).
- A blocked stage defers only its dependents under published `policy.stageDependencies`. Independent stages, including generated-only terminal runtime refresh, still apply; the plan remains `blocked` with the stage's exact blockers.
- The local-only path works without a Hub. Absent Node registration is current, not an onboarding side effect.
- A stale registered Node under a current sync-disabled project policy is Lervo debt without blocking local migration. A legacy singleton Node is transitioned inside the guarded service apply, its definition archived after the repository Node verifies ready.
- CLI acquisition remains an explicit installation-environment responsibility and is never reported as repository-upgrade evidence.
- An `event_writer` stage requires `terminal_integration` and `node` applied first and activates event schema 4 through the existing event-contract evidence, plan, and apply contract, after a recoverable backup. A deferred stage applies only if it becomes ready in the same run; otherwise it is skipped with its blockers. Local-only and Node-absent checkouts activate in the reviewed apply. Hub-enabled checkouts with a Node re-observe Node health and Hub capability, or report the exact blocker and remedy ([ADR-0470](../../decisions/operations/services/0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md)).
- A `knowledge_store` stage, ordered after `event_writer` because the store writes schema 20, runs the knowledge store migration's plan, apply, and verify only under `lervo upgrade --apply --knowledge-store` ([migration](../../specifications/knowledge/knowledge-store/migration.md#running-it)). Without the flag it reports where the repository's knowledge is, `current` or Lervo debt for a failed verification check, so a host follower never moves a repository on its own. With the flag it also resumes an apply that stopped before its verify.
- An `event_writer_backup_retention` stage, ordered after `event_writer`, removes event writer backups below the selected writer version once the next activation superseded them more than 14 days ago. The selected version's backup, the rollback point, always stays. Without a verified rollback point, after a writer rollback, or on any unreadable state it keeps every backup. The plan lists each removal with its bytes, and the receipt reports the bytes reclaimed. A failed removal never fails the upgrade: the receipt holds the stage as Lervo debt (`event_writer_backup_retention_failed`) and the next run retries it ([ADR-0651](../../decisions/operations/storage/0651-prune-superseded-event-writer-backups.md)).
- An independent `host_service` stage requires no other stage and installs, activates, or transactionally replaces the one host resident service (launchd or systemd user) when a registered checkout without a Node needs a resident. It never duplicates a Node's resident.
- A `replica_service` stage, last and after `node`, applies on a host with a registered Node or a coordinator configuration. It points the host's `current` Node runtime pointer at the bundled runtime. With a coordinator configuration, it installs or transactionally replaces the `dev.lervo.repository-replica` (launchd) or `lervo-repository-replica.service` (systemd) coordinator service that runs through that pointer ([ADR-0483](../../decisions/coordination/sync/0483-run-replica-commands-through-one-current-runtime.md)). An unchanged definition whose running process is not bound to that runtime is restarted with reason `replica_service_stale_runtime` ([ADR-0573](../../decisions/distribution/0573-restart-a-replica-coordinator-that-runs-a-superseded-runtime.md)).
- Legacy coordinator configuration migrates only when `~/.lervo/repository-replica-coordinator.json` exists and the user state directory has no coordinator configuration. An existing destination wins and the legacy file is never read. An explicit `LERVO_USER_STATE_DIRECTORY` disables the legacy location. Apply rechecks the legacy bytes, exclusively creates the owner-only `<legacy>.pre-adr-0483` backup, and publishes a complete mode-0600 destination without replacing an existing file. It removes the legacy file only after the service runs from the migrated path; failed service activation restores the predecessor and leaves the legacy file in place.
- Migration converts only a `peer.remoteRuntimeExecutable` matching `<dir>/<hash16>/node-runtime.js` to `peer.remoteRuntimesDirectory: <dir>`. Other explicit paths remain overrides, reported as `peerRuntimeOverride: true` with an explanation that they do not follow later deploys. An unreadable legacy configuration blocks the stage. These migration requirements do not establish that an installed host has completed migration.
- The `node` stage keeps the host's `current` CLI pointer at the running CLI install and migrates the registered Node configuration. Every version-specific CLI install path, in CLI fields or argument lists, becomes `<cli>/current/dist/<file>`. A Node runtime pin becomes `<runtimes>/current/...` once that pointer exists. Apply rechecks the source hash and keeps an owner-only `.pre-adr-0488` backup. Only the guarded service transition replaces the configuration, while the Node is stopped and its work admission is frozen. A configuration-only change restarts the unchanged definition. A host whose configuration was migrated in place recovers through its retained backup ([ADR-0489](../../decisions/operations/services/0489-migrate-node-configurations-only-inside-the-service-transition.md)). Other CLI values remain reported overrides. The plan exposes only field names and hashes ([ADR-0488](../../decisions/operations/services/0488-point-node-configurations-at-one-current-cli.md)). The stage never deletes or rewrites `discordConversation`, `discordConversations`, or `outcomeSupervision.resultOrigin`; their values keep their bytes through every rewrite, and a Node that still reads them ignores them and warns with `node_config_discord_ignored` ([ADR-0673](../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)).
- Node startup and `--check-config` name the field and path of a missing startup executable with `configured_executable_unavailable`. `lervo repository node status` reports missing configured executables and pinned fields per instance before a restart, and degrades the fleet when one is missing. These requirements do not establish that an installed host has migrated.

## Evidence

- [ADR-0214](../../decisions/operations/services/0214-bounded-repository-upgrade-orchestration.md)
- [ADR-0475](../../decisions/operations/services/0475-judge-node-replacement-readiness-by-regression.md)
- [ADR-0480](../../decisions/operations/services/0480-defer-node-cache-warmups-past-readiness.md)
- [ADR-0484](../../decisions/operations/services/0484-keep-upgrades-exclusive-with-background-knowledge-work.md)
- [ADR-0487](../../decisions/operations/services/0487-plan-and-apply-approval-free-upgrades-in-one-exclusive-window.md)
- [ADR-0488](../../decisions/operations/services/0488-point-node-configurations-at-one-current-cli.md)
- [ADR-0489](../../decisions/operations/services/0489-migrate-node-configurations-only-inside-the-service-transition.md)
- `apps/node-runtime/test/startup-deferred-work.test.ts`
- `apps/cli/test/node-fleet-readiness.test.ts`
- `apps/cli/test/node-fleet-readiness-policy.test.ts`
- `apps/cli/test/upgrade-command.test.ts`
- `apps/cli/test/upgrade-knowledge-materialization-wait.test.ts`
- `apps/cli/test/upgrade-resident-exclusion.test.ts`
- `apps/cli/test/upgrade-safe-apply.test.ts`
- `apps/cli/test/terminal-integration.test.ts`
- `apps/cli/test/upgrade-node.test.ts`
- `apps/cli/test/upgrade-independent-stages.test.ts`
- `apps/cli/test/upgrade-stage-policy.test.ts`
- `apps/cli/test/upgrade-knowledge-store-stage.test.ts`
- `packages/repository-knowledge-runtime/test/knowledge-store-migration.test.ts`
- `apps/cli/test/event-writer-activation-stage.test.ts`
- `apps/cli/test/knowledge-host-service.test.ts`
- `apps/cli/test/upgrade-event-writer-host-service.test.ts`
- `apps/cli/test/repository-command.test.ts`
- `packages/repository-knowledge/test/repository-layout-migration.test.ts`
- `packages/repository-knowledge/test/materialization-settlement.test.ts`
- `scripts/distribution/test/runtime-service-management.test.mjs`
