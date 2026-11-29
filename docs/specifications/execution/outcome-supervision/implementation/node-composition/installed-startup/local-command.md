# Local supervision command

`lervo-node supervise --config <config.json>` runs the existing supervision service without a Hub or conversation transport. Its owner-only JSON configuration contains exactly `schemaVersion: 1`, `repositoryRoot`, and `outcomeSupervision`, with a 1 MiB limit. Relative repository roots resolve from the configuration file's directory. The command reuses the existing exact supervision parser, provider login boundary, workspace configuration, and installed authority binding.

`lervo-node supervise --check-config <config.json>` validates the private configuration without opening storage, observing authority, or starting a provider. Success proves only configuration validity. The running command checks current authority through the normal service, retaining all mandate expiry, resource accounting, responsibility, designated-host, and effect admission rules.

`lervo-node supervise --config <config.json> --request-stdin` reads one bounded UTF-8 request from stdin, binds it under the installed owner lease through the [shared request intake](request-intake.md), prints its canonical event ID, and starts the same service.

- Identical stdin replayed on the same current goal returns the existing binding.
- Empty, malformed, or oversized input fails before service startup.
- A different source cannot replace an already bound goal.
- Under `outcomeSupervision.standing`, the request enters standing intake, which may start the next successor goal when the current goal is settled and the grant remains. A scoped service running on the same lineage follows that successor on its next cycle.
- A typed intake refusal exits with `request_refused_<code>` using the shared intake's bounded codes; no event is written. For example, `request_refused_owner_busy` applies when a running service holds the owner fence past the 30-second local deadline.

A Node ignores a `resultOrigin` that a configuration still sets and warns with `node_config_discord_ignored` ([ADR-0672](../../../../../../decisions/execution/applications/0672-make-the-ade-the-reference-surface-and-remove-discord.md)). Accepted results remain in canonical workstream and artifact records.

## Process lifetime

The command installs SIGINT and SIGTERM handlers before opening the service. A stop during startup closes the opened service without starting its loop. A normal stop drains service shutdown before returning exit status zero. Duplicate signals do not close the service twice. Startup, service, or shutdown failure returns nonzero status. Signal handlers are removed on every settled path.

## Health and privacy

Each observed service health update writes one JSON line containing `schemaVersion: 1`, `component: "supervision"`, and `status`. Only unavailable health includes `failureCode` and the blocked or uncertain cycle's bounded attention `reasonCodes`.

These process observations are neither canonical events nor acceptance receipts. Ready proves service operation, not goal completion. Blocked or uncertain work remains unavailable under the existing service contract. Idle cycles without a fresh report create no health observation.

Health output excludes prompts, task prose, filesystem paths, credentials, provider errors, and configuration bodies. The shared service's diagnostic logger has a separate boundary: it can retain error messages and up to three causes, with combined-message limits of 200 characters for cycle and evidence-read failures and 400 for uncertain effects. These limits do not bound the whole line, and the formatter performs no general redaction; upstream errors can therefore retain those contents in diagnostic text. Diagnostics default to the process error stream unless a logger is supplied. No local-command exemption from this shared behavior is established. See [Service diagnostics and recovery evidence](readiness-and-failure.md#service-diagnostics-and-recovery-evidence) for exact formatting and callback failure behavior.

A failed health write fails the service. The command adds no event schema, authority source, polling loop, persistent registry, or automatic service installation.
