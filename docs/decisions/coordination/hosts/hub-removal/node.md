# Hub removal: the Node

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

## The Node: why this is the hard part

Today a Node cannot start without a Hub. `openNodeRuntime` in `deployment.ts` refuses to start unless:

- the project has `hubSyncEnabled: true`,
- its settings have a `hub` and a `sync` block,
- the token file can be read.

Its main loop is the loop that sends events to the Hub (`runOutboundSyncLoop`). The new Node waits for local event changes instead.

### The health file

Four checks read it, and each would reject a Node without a Hub:

| Check                            | What it wants today                            | Change                                    |
| -------------------------------- | ---------------------------------------------- | ----------------------------------------- |
| `health.ts`                      | `sync` and `workstreamReplication` are `ready` | `workstreamReplication` may be `disabled` |
| `node-fleet-readiness-policy.ts` | The same, or it undoes the upgrade             | The same                                  |
| `runtime-readiness-contract.mjs` | The same, and no unknown field                 | The same                                  |
| `event-reader-inventory.ts`      | The same `destinationId` as the registry       | No change. See below                      |

**`sync` keeps its name and gets a new meaning:** the state of the local loop. No new field is needed.

| State         | Meaning                                                                                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pending`     | Still starting. The Node stays `starting`                                                                                                                                                                                                                                                  |
| `ready`       | All of this is true: the store is open, the knowledge loop has started, the result-branch loop and its local event watch have started when supervision configures them, and the newest event was read. Without knowledge work set up for the project, the knowledge loop counts as started |
| `unavailable` | The loop failed. `failureCode` says why                                                                                                                                                                                                                                                    |

| `failureCode`                 | Meaning                                          |
| ----------------------------- | ------------------------------------------------ |
| `local_loop_failed`           | The local loop threw an error, at start or later |
| `knowledge_loop_start_failed` | The knowledge loop could not start               |

- **Fields:** `status` and `failureCode`, as today. No message, path or output, so nothing private is written.
- **What happens next:** the Node writes the code and exits with an error, as it does today when its loop throws. It does not retry inside the process. launchd and systemd start it again after about 5 seconds, because both restart a service that failed.
- **A hang** writes no code. `sync` stays `pending`, and the upgrade stops waiting with `node_fleet_readiness_timeout`.
- `hub_unavailable` is never written again. It stays readable in old files.

Without this, the Node would report `ready` on its first write, before anything runs, and an upgrade could accept a Node that never worked. Tests: a loop that throws at start, a loop that hangs, and a knowledge loop that cannot start. The upgrade must refuse all three.

The other three Hub parts are `disabled`.

### The `destinationId` label

Leaving it out would break readers: 0.80.0 accepts exactly three identity fields, and calls the whole health file invalid otherwise.

- The Node keeps writing it as a label. It takes the value from its entry in `node-fleet.json`, found by project ID. It never reads it from the ignored `hub` block.
- If it cannot read an entry when it starts, it leaves out the whole `eventReaderIdentity`. The file stays valid in 0.80.0 and in the new CLI.

What a format raise then does depends on the registry at that moment:

| Registry                 | 0.80.0 and the new CLI                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| No entry for the project | Treat it as a project without a Node, and go on. This is how 0.80.0 already treats a Node that is not registered |
| An entry is there now    | Refuse with `reader_inventory_node_identity_mismatch`                                                            |
| Cannot be read           | Refuse with `reader_inventory_fleet_unavailable`                                                                 |

0.80.0 checks the registry only when `hubSyncEnabled` is `true`. The new CLI always does.

## `apps/node-runtime/src`

| File                                                                                                                                                                                       | What it does today                                           | Decision                                                                                       | Replacement                                 | Undo | Proof |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------- | ---- | ----- |
| `deployment.ts`                                                                                                                                                                            | Opens the Node and runs the Hub loop                         | Change                                                                                         | A loop that waits for local events          | U1   | P3    |
| `config.ts`, `config-types.ts`                                                                                                                                                             | Require `hub` and `sync`                                     | Change. Ignore `hub`, `sync`, `remoteCommands` and `workspaceCoordination`, whatever they hold | A warning, like `discord-config-removal.ts` | U2   | P4    |
| `discord-config-removal.ts`                                                                                                                                                                | Warns about removed Discord fields                           | Keep. The Hub fields get their own file and code                                               | —                                           | —    | P4    |
| `config-values.ts`, `config-executables.ts`                                                                                                                                                | Check settings. One path reads `remoteCommands.providerHost` | Change. Remove that path                                                                       | —                                           | U1   | P2    |
| `config-preflight.ts`, `credentials.ts`                                                                                                                                                    | Read the Hub token                                           | Remove                                                                                         | None                                        | U1   | P3    |
| `deployment-transports.ts`, `runtime-idle-wait.ts`, `runtime-hint-availability.ts`                                                                                                         | Hub connections and waiting on the Hub                       | Remove                                                                                         | `local-event-wakeup.ts`                     | U1   | P3    |
| `sync-cycle-observer.ts`                                                                                                                                                                   | Runs Hub workstream and reservation work                     | Remove                                                                                         | None                                        | U1   | P2    |
| `workstream-replication.ts`, `workstream-revision-reader.ts`                                                                                                                               | Copy workstreams                                             | Remove. Only Hub code uses them                                                                | Local workstream                            | U1   | P2    |
| `control-runtime.ts`, `control-loop.ts`, `trust.ts`, `remote-command-config.ts`, `repository-work-execution-profile-config.ts`                                                             | Remote commands                                              | Remove                                                                                         | None                                        | U1   | P2    |
| `managed-provider-runtime.ts`                                                                                                                                                              | Remote command ports, and `createNodeProviderAdapter`        | Change. Keep the adapter function                                                              | —                                           | U1   | P2    |
| `package.json`                                                                                                                                                                             | Dependencies                                                 | Change. Adds `repository-registry` for the label, which depends on nothing here                | —                                           | U1   | P2    |
| `lifecycle.ts`, `open-ports.ts`, `cli.ts`, `process-runtime.ts`                                                                                                                            | Start, reload and stop                                       | Change. Remove sync, remote-control and token parts                                            | —                                           | U1   | P3    |
| `health.ts`, `health-contract.ts`                                                                                                                                                          | Health file                                                  | Change as above. The contract does not change                                                  | —                                           | U2   | P4    |
| `knowledge-hub-coordinates.ts`                                                                                                                                                             | Passes Hub settings to the knowledge child                   | Remove                                                                                         | None                                        | U1   | P2    |
| `knowledge-convergence-ownership.ts`, `deployment-knowledge.ts`, `repository-knowledge-loop.ts`, `knowledge-worker-process.ts`, `knowledge-worker-cli.ts`, `knowledge-worker-admission.ts` | Local knowledge work, with Hub parts                         | Change. Remove the Hub parts                                                                   | `standalone`                                | U1   | P3    |
| `supervision-execution-host.ts`, `supervision-authority-source.ts`                                                                                                                         | A version 1 mandate is refused when `hubSyncEnabled` is true | Keep. Loosening a safety check needs its own decision                                          | —                                           | —    | P4    |
| `supervision-workstream-state.ts`                                                                                                                                                          | Reads `hub_replication_import`                               | Keep                                                                                           | —                                           | —    | P4    |
| `supervision-startup.ts`                                                                                                                                                                   | Mentions the Hub once                                        | Change. Comment or text only, checked when edited                                              | —                                           | U1   | P2    |
| `repository-replica-*.ts`                                                                                                                                                                  | ssh copies                                                   | Keep (D7)                                                                                      | —                                           | —    | P2    |
| `test/runtime.test.ts`, `test/managed-provider-runtime.test.ts`, `test/control-loop.test.ts`                                                                                               | Use a real Hub or remote commands                            | Remove the Hub cases. Keep the local ones                                                      | New local-loop tests                        | U1   | P1    |
