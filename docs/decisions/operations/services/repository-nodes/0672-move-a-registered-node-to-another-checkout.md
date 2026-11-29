# ADR-0672: Move a registered Node to another checkout

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0202](../0202-repository-node-fleet-identity-and-registry.md) (a different root for the same project), [ADR-0203](../0203-read-only-repository-node-onboarding-reconciliation.md) (registry reconciliation), [ADR-0489](../0489-migrate-node-configurations-only-inside-the-service-transition.md) (accepted configuration changes and rollback)
Related: [ADR-0207](../0207-transactional-repository-node-apply-and-readiness.md), [ADR-0475](../0475-judge-node-replacement-readiness-by-regression.md), [repository Node fleet roadmap](../../../../roadmap/coordination/repository-node-fleet/fleet.md)

## Context

On the Mac, the argo project `prj_20e9601072f846e7` has one registered Node, `node_argo_macbook`, running as `com.lervo.node.a08ac353ad18d5f08cf7f441`. The fleet registry and the Node configuration both name `/Users/jonghyeok/orca/argo`. The owner now works in `/Users/jonghyeok/Lervo/argo`, which `repositories.json` registers. Every follower pass ran `lervo upgrade` there and failed.

Hand edits, later restored byte for byte, showed three walls in a row:

1. Planning refused with `node_fleet_project_conflict`. ADR-0202 kept a different root for the same project a conflict "until relocation reconciliation is implemented".
2. With only the registry edited, apply refused with `node_fleet_config_mismatch`, because the configuration still named the old root.
3. With the configuration edited too, the upgrade fence refused with `service_upgrade_fence_invalid` (`session_missing`). The fence opens the work admission store at the root the configuration names. The running Node holds its session in the old root's store, `<root>/.lervo/data/node-work-admission.sqlite`.

The service identity already survives a move: `serviceInstanceId` hashes the project ID, repository identity hash, and Node ID, not the root. ADR-0489 already replaces a configuration only while the Node is frozen and stopped, and the fence reads the configuration before the replacement. What was missing was a rule that accepts the move and a transition that hands the work scope from one root's store to the other.

## Decision

### The planner recognizes a move

`createNodeFleetOnboardingPlan` plans `registry.reconciliation: move` when all of these hold for the project's registered entry and the desired coordinates:

- The project ID, Node ID, repository identity hash, service instance ID, and service manager are unchanged.
- The canonical roots differ.
- The host repository registry beside the fleet registry records the desired root as this project's checkout.

The move action is `move_fleet_instance`, required. The plan keeps the registered entry in `registry.current`. Any other root or Node difference still fails with `node_fleet_project_conflict`. The host repository registry is read only when the roots differ, so an unchanged Node never depends on it. `registerNodeFleetInstance` applies the same rule. A move returns `change: moved`, replaces the entry, and keeps its first `registeredAt`.

### The upgrade stage plans the move with hashes only

When the plan is a move, `lervo upgrade` inspects the installed configuration. If it still names the registered root, the stage is `safe_apply` with reason `node_repository_root_moved`. The stage adds `repositoryRootMove: { sourceHash, movedHash }`, hashes of the current bytes and of the candidate. The candidate is the parsed configuration with only `repositoryRoot` set to the new root, written as two-space JSON with a final newline, like ADR-0488's migration. The plan carries no path.

The stage is `blocked` with reason `node_repository_root_move_blocked` in two cases:

- The configuration names neither root, or cannot be read.
- A legacy singleton transition would run in the same apply.

A move is the one configuration change of its transition. A pending ADR-0488 executable migration is still reported and applies on the next upgrade, from the moved configuration.

Apply re-inspects and refuses with `node_repository_root_move_plan_stale` if the hashes changed. It then writes the original bytes to `<config>.pre-root-move-<12 hex>`, owner-only, beside the configuration and outside both checkouts. An identical backup is reused; a different one fails with `node_config_backup_conflict`. Apply writes the candidate to a private temporary file and passes it to the service manager as `--configuration-source`. It never writes the configuration itself.

### Node fleet apply accepts the old root only on a move

On a move, `applyNodeFleetOnboarding` requires the installed configuration to name the registered root, not the desired one. It also requires a configuration source that names the desired root with the same destination and Node. A move without a source fails with `node_fleet_move_config_required`, so `lervo repository node apply` cannot half-move a Node. Every other plan keeps the ADR-0207 check unchanged.

The readiness baseline comes from the registered entry's health path, where the running Node writes. Readiness is then observed at the new root's health path. When a failed replacement is judged against its restored predecessor (ADR-0475), the witness reads the old root's health path, because the restored Node runs there.

### The transition hands the work scope from one root's store to the other

The guarded configuration transition accepts a candidate whose only difference is the top-level `repositoryRoot`. The new root must be a canonical absolute path to a real directory this user owns, not a symbolic link. Any other change with it is still refused.

The fence reads the configuration before replacement, so it freezes the scope in the old root's store under the running Node's digest. It then waits for admitted work to drain, as ADR-0489 describes. On a move, the transition replaces the file but does not move the frozen binding with `replaceFrozenConfiguration`. That binding belongs to the store being left. The replacement Node starts from the moved file and registers its own binding in the new root's store. After unfreeze, the old store holds exactly what the stopped Node left: its own binding, no freeze, no session.

If the replacement does not stay active, the transition restores the original bytes. The predecessor then registers again in the old store, which is still frozen under its own digest.

### Compensation carries the configuration back

ADR-0489 keeps a migrated configuration after a failed readiness check, because its paths still resolve. A move is different. Keeping the new root while the registry names the old one would leave the Node and the registry disagreeing. So when readiness fails or the fleet registry cannot record the move, compensation runs a Node `rollback` with `--configuration-source` pointing at a private copy of the original bytes. It does this even when the service definition did not change.

The service manager now accepts `--configuration-source` on a Node rollback as well as an upgrade. The rollback passes through the same fences. It freezes the scope in the new root's store, stops the replacement, restores the bytes, and starts the predecessor at the old root.

### Upgrade output names host stages

`host_service`, `replica_service`, and `runtime_retention` change the host's shared services and runtimes, not the repository the upgrade runs in. A repository hold does not hold them. That is intended, but on the held `~/Lervo/argo` during the v0.73.0 rollout they looked like a hold violation. Now:

- The plan text prefixes these stages with `host stage ·`.
- A held plan says the hold does not stop host stages.
- A receipt marks each applied host stage `(host stage)` and lists them in `hostStages`.

### The old checkout is not modified

A move writes no file in the checkout it leaves. Its tracked and untracked files stay byte for byte as they were. The only writes there come from the work admission store: the fence's freeze and unfreeze, and the old Node's own session ending at stop. Failure records from `lervo upgrade` are written in the new checkout. The backup sits beside the configuration.

## Events, state, and failure meaning

No event is added.

New state and values:

- `NodeFleetRegistryReconciliation` adds `move`, and onboarding actions add `move_fleet_instance`.
- Fleet registration change adds `moved`.
- The upgrade stage adds `repositoryRootMove` with `sourceHash` and `movedHash`.
- The upgrade receipt adds `hostStages`, the applied stages that changed the host rather than the repository.
- `<config>.pre-root-move-<12 hex>` is an owner-only backup of the configuration a move replaced, written once per source content. It holds the same bytes as the configuration, so it has the same privacy class.

New stage reasons:

- `node_repository_root_moved`: the Node will restart at the registered checkout the owner works in, with only its root rewritten.
- `node_repository_root_move_blocked`: the plan is a move, but the configuration does not name the registered root, or a legacy singleton transition would join it. Nothing is changed.

New failure codes, each with fixed text and no paths:

- `node_repository_root_move_plan_stale` (upgrade apply): the configuration changed after the move was planned. Nothing was written, not even the backup.
- `node_fleet_move_config_required` (Node fleet apply): a move plan arrived without a prepared configuration source. Nothing was changed.

Any later failure leaves the registry and the service definition at their previous bytes, and the configuration back at its original bytes. `service_upgrade_failed` means the transition restored them itself. A readiness or registration failure means compensation restored them. As with any compensation, `service_upgrade_unknown` means restoration could not be verified.

## Compatibility and deploy order

A CLI without this decision still refuses the move with `node_fleet_project_conflict` and changes nothing. Configurations keep their format, and only `repositoryRoot` changes.

1. Install the CLI release containing this decision on the Mac.
2. Let the follower run `lervo upgrade` in `/Users/jonghyeok/Lervo/argo`, or run it there once. Do not stop or restart the argo Node by hand, and do not edit `node-fleet.json` or the Node configuration.
3. Confirm with `lervo repository node status` that the argo instance reports the new root and is ready. Then confirm that `/Users/jonghyeok/orca/argo` is unchanged.

## Consequences

- A Node follows its project to another registered checkout through the normal upgrade, with the same service identity and no manual file edits.
- Work never runs in both roots at once. The old root's scope stays frozen until the predecessor has stopped, and the replacement admits work only in the new root's store.
- The replacement can admit work in the new store before the service transition finishes. A restore stops only a replacement that did not stay active, and compensation freezes the new store before it stops a running one.
- The old checkout can be deleted by its owner after a successful move. Lervo never deletes it.

## Verification

Focused tests show:

- **Registry:** a move plan keeps the service identity, reads the predecessor's health at the old checkout, and records `moved` with the first registration time. The old checkout's files stay byte-identical. The project conflict remains for an unregistered checkout, another repository identity, another Node ID, or a host registry naming a third checkout. Each refusal leaves the registry bytes unchanged.
- **Transition with real SQLite admission at both roots:** a root-only change is recognized, and a root change with any other field is not. A move to a symbolic link or a missing directory is refused. An upgrade with a fake systemd moves the session from the old store to the new one, and the old store ends with its own binding, no freeze, and no session. A rollback with a configuration source carries it back. A replacement that does not start restores the original bytes, the definition, and the old store's session.
- **CLI apply with a fake launchd and real admission:** a move updates the registry, configuration, and running Node. The baseline is read at the old health path and readiness at the new one. The backup holds the original bytes outside the checkout, and the old checkout is unchanged. A move without a source and a configuration edited after planning both change nothing. A replacement that does not start, readiness that never arrives, and a registry that cannot record the move each leave the registry, configuration, and service definition at their original bytes, with the Node running at the old checkout.
- **Host stages:** a held repository's plan prefixes the three host stages with `host stage ·`. Its receipt lists exactly the applied host stages in `hostStages`, and none of the repository's own stages.
- **Upgrade stage:** a move plans `node_repository_root_moved` with hashes and no paths. Its candidate rewrites only the root and the apply leaves the configuration untouched. A configuration naming a third root, or a legacy singleton, plans `node_repository_root_move_blocked`.

No installed host has been moved by this change. The argo Node still runs at `/Users/jonghyeok/orca/argo` until a release containing it is installed and `lervo upgrade` runs.
