# Node apply and upgrade

## Identity and registry

- Installed Nodes use deterministic project, repository, and Node identity.
- An owner-only local registry binds root, destination, runtime, service, and health coordinates. It contains no credentials.

## Apply and upgrade

Exact apply runs in this order:

1. Transactionally install or upgrade.
2. Require three stable complete observations.
3. Register.

`lervo upgrade` owns the Node stage of a repository upgrade.

## Removed capabilities

[ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed:

- Organization enrollment
- Wave rollout
- Signed rollout delivery
- Recovery
- Predecessor rollback
