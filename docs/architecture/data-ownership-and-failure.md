# Data Ownership and Failure Boundaries

Status: `active`
As of: 2026-12-03

## Data ownership

| Data                                      | Canonical owner                  | Sync default                                      |
| ----------------------------------------- | -------------------------------- | ------------------------------------------------- |
| Repository files and tracked Lervo policy | Git repository                   | User-controlled                                   |
| Local event chain and CAS                 | Project node                     | Off                                               |
| Generated knowledge indexes               | Rebuildable from tracked sources | Git-capable                                       |
| Lervo knowledge (after store migration)   | Lervo store, one writer          | The host store writes; store export and import    |
| Credentials and mutable observations      | Local runtime                    | Never as source docs                              |
| Repository Node fleet registry            | User-local deployment state      | Never; contains no credentials                    |
| Hub read models and command queue         | Hub                              | Explicitly authorized                             |
| Capability packages and derived lock      | Project or user local storage    | Off; explicit Hub publish only                    |

[ADR-0687](../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (accepted) makes Lervo knowledge canonical in the Lervo store, where one writer versions it. Lervo knowledge covers owner rules, learned skills, the knowledge catalog, normalization and canonicalization results, claims, relations, and citations. Without a Hub, the host's store writes. This applies to a repository once its migration sets `store` authority. Until then, writers and readers keep using the repository.

The owner retired the Hub, the Worker, and the WSL host: Lervo runs on one local Mac until the owner rebuilds the Hub. [ADR-0694](../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) (proposed) makes the Mac's host store the knowledge writer and removes ADR-0687's Hub writer and replicas. ADR-0687 still describes the Hub writer until ADR-0694 is accepted. Moving a store between hosts uses store export and import.

[ADR-0688](../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md) (one Hub per organization, agents on workers) is superseded by ADR-0694. A future Hub starts from a new decision and does not inherit ADR-0688's roles.

## Failure posture

- Invalid contracts fail closed.
- Uncertain external effects are not automatically retried as if nothing happened.
- Event failure before commit rolls back a managed write.
- Failure after a committed event preserves exact output and requires recovery.
- Missing telemetry lowers assurance and never upgrades a claim.

## References

- [System architecture](system.md)
- [Execution and evidence specification](../specifications/execution.md)
