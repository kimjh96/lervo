# Direct provider terminals

Direct provider terminals use a narrower native-hook path. Each prompt queries knowledge and receives exact-hash context when preparation succeeds.

## Failure behavior

Under [ADR-0327](../../../decisions/execution/providers/hooks/0327-availability-safe-unmanaged-terminal-hooks.md), direct root-session hooks are availability-safe. When preparation, query projection, lifecycle inspection, or persistence fails internally, the hook returns empty success and records no evidence.

Only these failures remain fail-closed:

- malformed bounded input;
- a runtime-integrity failure;
- an attached-worker isolation violation.

## Context references

- Stop may observe exact context-reference markers.
- A root turn observed while knowledge is not current records `completionResult: allowed` instead of blocking.
- New markers are standalone Markdown HTML comments; legacy plain v1 tokens remain accepted.

## Evidence boundary

- Privacy-bounded preparation, reference, and turn events prove neither provider acceptance nor internal use.
- They cannot satisfy managed E1–E4 because Lervo did not create or fully observe the provider process.
- Hosted ADE sessions ([ADR-0613](../../../decisions/execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md)) add hosted observations beside this unmanaged ladder; those observations are also never E1–E4.
- Opaque coordinates bind prompt and Stop events without raw provider IDs or conversation text.
- An exact managed worktree binds one writer and generation without claiming managed-provider telemetry.

## Terminal integration

Terminal integration merges Lervo's handlers into Codex and Claude hook configuration without replacing provider settings. It backs up the files before applying the change, verifies the result, and restores the backup when verification fails. Invalid or conflicting configuration blocks migration.

## Bounds and checkpoints

- Direct hooks prepare at most 8 KiB and retain bounded coordinates.
- Unattached and integrator Stop require global checkpoints for changed revisions.
- Worker Stop validates its workspace, writer, lease, and scoped diff and records a private checkpoint; foreign global movement is informational.
