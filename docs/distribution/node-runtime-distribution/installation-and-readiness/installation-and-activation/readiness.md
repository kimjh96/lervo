# Readiness

Check service-manager stability separately from the owner-only health snapshot. [ADR-0672](../../../../decisions/execution/applications/0672-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Discord Gateway and its readiness observation.

Fleet readiness also requires the installed external SDK dependency graph to match its content-addressed runtime. Missing files plan `node_runtime_dependencies_missing`; different bytes or redirected links report `node_runtime_dependency_conflict`. Service health cannot substitute for this check.

Startup and `--check-config` import the SDK before services open. `runtime_dependency_unavailable` means SDK installation material could not be loaded; it makes no claim about login or provider availability. This import preflight starts no provider and sends no network request. See [ADR-0492](../../../../decisions/operations/services/0492-install-and-verify-node-runtime-dependency-closures.md).
