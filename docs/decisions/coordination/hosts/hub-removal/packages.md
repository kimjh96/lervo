# Hub removal: packages to remove whole

Status: `accepted`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md), which explains the decision, undo, and proof codes.

"Callers" counts imports and `package.json` dependencies outside the packages being removed.

## Hub only: remove whole

| Package                              | Files / lines | What it does today                | Callers left           | Decision                                              | Replacement       | Undo | Proof    |
| ------------------------------------ | ------------- | --------------------------------- | ---------------------- | ----------------------------------------------------- | ----------------- | ---- | -------- |
| `apps/hub`                           | 75 / 9,975    | Hub HTTP server and trace page    | `node-runtime` tests   | Remove                                                | None              | U1   | P1 P2    |
| `apps/hub-runtime`                   | 22 / 2,250    | Starts and configures the Hub     | None                   | Remove                                                | None              | U1   | P1 P2    |
| `packages/hub-command`               | 12 / 1,233    | Writes and tracks remote commands | None                   | Remove                                                | None              | U1   | P1 P2    |
| `packages/hub-control`               | 7 / 444       | Reads commands for review         | `conversation-control` | Remove                                                | None              | U1   | P1 P2    |
| `packages/hub-policy`                | 7 / 461       | Signs policy                      | None                   | Remove                                                | None              | U1   | P1 P2    |
| `packages/hub-sync`                  | 16 / 1,302    | Hub side of event sync            | `sync`                 | Remove                                                | None              | U1   | P1 P2    |
| `packages/hub-sync-sqlite`           | 61 / 13,089   | Hub database                      | `node-runtime` tests   | Remove. The database itself is kept (ADR-0694 step 6) | None              | U1   | P1 P2    |
| `packages/hub-trace`                 | 8 / 901       | Trace page data                   | None                   | Remove                                                | None              | U1   | P1 P2    |
| `packages/workspace-reservation-hub` | 6 / 456       | Reserves paths at the Hub         | `node-runtime`         | Remove                                                | Local path claims | U1   | P1 P2 P3 |

The totals above count every tracked file. The first scan listed 28,757 lines because it counted only `src` and `test`, leaving out `package.json`, assets and config files.

## Command packages: remove whole

Their only entry into the product is the Node's `remoteCommands` path: `control-runtime.ts`, `control-loop.ts`, `trust.ts` and `managed-provider-runtime.ts`. Commands and policy arrive there only over the Hub. Types are also used by the packages themselves and by tests.

| Package                            | Files / lines | What it does today                                                               | Decision                                                         | Replacement                                                                    | Undo | Proof    |
| ---------------------------------- | ------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---- | -------- |
| `packages/remote-command`          | 23 / 2,674    | Receives signed commands                                                         | Remove                                                           | Local conversations and supervision                                            | U1   | P1 P2    |
| `packages/remote-command-contract` | 7 / 642       | Command shapes and signatures                                                    | Remove. One `orchestrator` test uses it and is rewritten         | None                                                                           | U1   | P1 P2    |
| `packages/remote-command-sqlite`   | 10 / 723      | Remembers used commands                                                          | Remove. `.lervo/data/remote-command-replay.sqlite` stays on disk | None                                                                           | U2   | P1 P2 P4 |
| `packages/policy`                  | 11 / 1,304    | Fetches and checks Hub policy. Holds the only class that checks a write approval | Remove                                                           | None. A run that needs approval to write files is refused, and a test shows it | U1   | P1 P2    |
| `packages/policy-contract`         | 10 / 684      | Policy shapes and signatures                                                     | Remove                                                           | None                                                                           | U1   | P1 P2    |
| `packages/policy-sqlite`           | 10 / 1,269    | Stores Hub policy                                                                | Remove. `.lervo/data/policy.sqlite` stays on disk                | None                                                                           | U2   | P1 P2 P4 |
| `packages/managed-provider-host`   | 15 / 1,661    | Runs a provider for a remote command                                             | Remove                                                           | `createNodeProviderAdapter` stays, because local supervision uses it           | U1   | P1 P2    |

**Not proven yet:** that no saved event holds an approval from this path. If one does, its schema stays, and the packages still go.
