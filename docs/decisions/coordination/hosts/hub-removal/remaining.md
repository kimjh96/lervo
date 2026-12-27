# Hub removal: what still names the Hub

Status: `accepted`
As of: 2026-12-26, checked on the branch that removed the last three leftovers
Part of: [Hub removal](../hub-removal.md). It explains the decision codes, such as D5.

The code removal deletes the 16 packages and every call to a Hub. These places still name the Hub after it. None of them sends a request.

## Kept on purpose

| Place                                                                                                                                                                 | Why it stays                                                                                                    | Decision |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------- |
| `apps/node-runtime/src/hub-config-removal.ts`, `packages/repository-registry/src/retired-hub-settings.ts` (used by the CLI and the Node continuity)                   | They find old Hub settings and report them. They never use them                                                 | D2, D3   |
| `packages/repository-knowledge-runtime/src/convergence-owner-host.ts`, `convergence-owner.ts`, `instruction-candidate-apply-authority.ts`                             | An owner file with `coordination.mode: "hub"` still parses. It gives `convergence_owner_hub_retired`, read-only | D4, D5   |
| `continuity-findings.ts`, `continuity-state.ts`, `apps/cli/src/knowledge-continuity-remediation.ts`                                                                   | Saved findings `owner_host_hub_unusable`, `hub_unavailable` and the `hub` field still read. Each says "retired" | D5       |
| `hubSyncEnabled` in `packages/core`, `packages/project` event-writer files, `apps/cli/src/mandate-installation.ts`, `apps/node-runtime/src/supervision-*`             | It is part of saved hashes and manifests. A supervision with it set still needs a designated execution host     | D5       |
| `hub_replication_import` in `apps/cli/src/repository-health-workstream.ts`, `workstream-snapshot-history.ts`, `apps/node-runtime/src/supervision-workstream-state.ts` | Saved workstream events use it                                                                                  | D5       |
| `sync.acknowledged` in `packages/event-contract/src/redaction.ts`, `hub` reader kind, `hub` owner mode                                                                | Saved events use them                                                                                           | D5       |
| `unavailable:hub_unavailable` in `apps/cli/src/node-fleet-apply-contract.ts`                                                                                          | Older receipts hold it. New ones say `disabled`                                                                 | D5       |
| `lervo workstream sync` and `reconcile`                                                                                                                               | Typing one says the Hub is retired. Both left the usage text and the hosted command list                        | —        |
| `packages/sync` (replica only), `packages/sync-contract` (project identity hash, convergence records, provider observation)                                           | Not Hub code                                                                                                    | D7       |
| Hub files on the Mac: `nodes/<projectId>/config.json`, `secrets/hub-sync.token`, the Hub data directory                                                               | The CLI never deletes or rewrites them. Sena moves them by hand, after a backup                                 | D3       |

## Left for later

| Place                                                   | What to do                       | Owner         |
| ------------------------------------------------------- | -------------------------------- | ------------- |
| Comments that still describe Hub behavior in kept files | Fix when the file is next edited | Whoever edits |

## Removed on 2026-12-26

These three were left for later on 2026-12-04.

- The `hubUnreachable` footer notice of `apps/ade`, its two messages, and its test case. Nothing produced the notice.
- `packages/orchestrator/src/workspace-assignment-claim.ts`, whole, with its test. Only that test called it. The CLI and the Node claim work through other code, and `packages/agent-workforce/test/workforce.test.ts` still tests that overlapping paths conflict.
- The exclude `apps/hub-runtime-dependencies/**` in the template of `packages/project/src/init-plan.ts`, in the default policy of `packages/repository-knowledge/src/policy.ts`, and in this repository's own `policy.yaml`. The files that other projects already saved keep their bytes, and the line matches no file there.
