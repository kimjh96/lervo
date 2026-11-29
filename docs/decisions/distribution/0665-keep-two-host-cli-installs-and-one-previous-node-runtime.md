# ADR-0665: Keep two host CLI installs and one previous Node runtime

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0571](0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md) (retention keeps the installs of the newest activations only; a rollback to a pruned install refuses), [ADR-0534](../operations/storage/0534-bound-installed-runtimes-and-convergence-artifacts.md) (one recent runtime instead of two; host upgrades and follower passes also retire runtimes), [ADR-0575](0575-follow-published-releases-on-every-host.md) (every finished follower pass runs retention)
Related: [ADR-0488](../operations/services/0488-point-node-configurations-at-one-current-cli.md), [ADR-0561](../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0579](0579-describe-the-bundled-node-runtime-once-per-upgrade-and-time-its-stages.md), [ADR-0651](../operations/storage/0651-prune-superseded-event-writer-backups.md)

## Context

On 2026-11-29, WSL held nine CLI installs in `~/.local/share/lervo/runtimes/cli/installs`: 0.64.0 at 357 MB and eight more at about 73 MB each, about 950 MB in all. All eight records in `host-activations.json` were `active`. ADR-0571 kept the install and the download of every retained record, and both link targets of each, so the 8-record journal pinned up to nine installs. Lowering `HOST_ACTIVATION_JOURNAL_LIMIT` to 3 was tried and broke two `host-upgrade.test.ts` cases. Both need more than three records as history: one checks four records, and the other rolls back a record that six later writes would evict. Neither needs the bytes of an old install.

`runtimes/node` held four runtimes of about 350 MB each. Services referenced only `current`, and a rollback pin held one more. ADR-0534 keeps every protected runtime plus the newest two others. It retires runtimes only in the planned `runtime_retention` stage of `lervo upgrade`, so a host upgrade or a follower pass never reclaimed any.

## Decision

1. **The journal is history; the rollback window keeps the bytes.** The journal still keeps the newest 8 records. From the newest record back, a record that can still be undone, `active` or `pending`, keeps its installs while all kept installs stay within 2 distinct ones (`HOST_RETAINED_INSTALLS`). A `pending` record keeps its installs regardless, because reconciling its crash may restore either side. A `restored` or `abandoned` record has nothing to undo and keeps nothing. A record's installs are those named by its link targets and its `release.installDirectory`. Targets outside the layout never count.
2. **Every other pin stays.** An install also stays while a current link, ADR-0488's `current` pointer, the ADR-0575 follower runtime link, or the install the follower process runs references it.
3. **Only the current download stays.** Rollback moves links and never reads a download. Re-applying a release downloads and verifies it again before the existing install is reused. So the only download kept is the one whose record's install the links run now. Every other release's download goes, including the previous release's.
4. **A rollback to a pruned install refuses.** Before any record is written or any link moves, `--rollback <id>`, both the plan and `--apply`, checks every link it would restore. If a target lies in an install directory of this layout that no longer exists, it fails with `host_upgrade_activation_pruned`. A target outside the layout is still left to the health gate. Rollback of the newest activation always passes this check, because its previous install is in the window.
5. **Node runtimes keep one recent other.** Runtime retention keeps `current`, rollback pins, every runtime a live process or a service definition or configuration references, and the newest one other runtime (`RECENT_RUNTIMES_KEPT = 1`, `keepNewest: 1` in the plan).
6. **Every host upgrade and every follower pass retires.** A successful `lervo host upgrade --from-release --apply` runs runtime retention once it releases the host upgrade lock, whether it activated or found the host current. After each repository pass that is not interrupted, the follower prunes installs under the host upgrade lock and then retires runtimes. That covers a release pass, a retry pass, and a converging pass. Retention is housekeeping. A busy lock, an observation it cannot complete, or a failed removal skips it, keeps everything it did not remove, and never fails the caller. `lervo upgrade` keeps its `runtime_retention` stage unchanged.

### Superseded test expectations

The two `rollbackActivation` cases in `host-upgrade.test.ts` pass unchanged, because the journal keeps 8 records and each rollback they make targets an install inside the window. `node-runtime-retention.test.ts` expected two recent runtimes to stay. Its fixture now retires runtimes 7 and 8 and keeps 9, and its 30-runtime backlog retires 28 instead of 27. `node-runtime-service-references.test.ts` now also retires runtime 8. Decision 5 supersedes those expectations.

### State, failures and privacy

No event, journal field, or state file is added. `host-activations.json` is unchanged and may name installs that no longer exist. Those records still show history, and rolling one back refuses with `host_upgrade_activation_pruned`. Its details carry `activationId`, the link `path`, and the removed `installDirectory`, all local paths. The refusal means nothing was changed. The owner can reinstall that release with `lervo host upgrade --from-release <tag> --apply`. The `pruned` list of an activation result now includes download directories of earlier releases. Runtime plans report `keepNewest: 1`.

## Consequences

- WSL keeps 2 installs, about 150 MB instead of about 950 MB, and one download of about 4 MB instead of eight. It keeps `current`, the pinned runtime, and one other: 3 runtimes instead of 4, about 350 MB less.
- Removing an install is irreversible. Under ADR-0561 the window is the cross-check: the newest activation and the previous release stay, so the rollback the follower and the owner use is never lost. A rollback further back fails visibly instead of half-applying, and reinstalling the release reverses the removal. The `pruned` list is the notice.
- The first cleanup on a host comes from the first CLI carrying this change. The old CLI installs the new release and prunes with ADR-0571's rules. After the handover, the follower's next pass prunes with these rules.
- The runtime retention inventory costs about 1.5 to 3.3 seconds per call on WSL (release-to-fleet roadmap). A follower pass now pays it once more, against passes that take minutes.

## Verification

`apps/cli/test/host-install-retention.test.ts` covers two-release retention with only the current download kept, a working rollback of the newest activation, a pruned-rollback refusal in plan and apply that leaves links and the journal unchanged, runtimes and a stale install retired on a follower pass, and a runtime that a live process references being kept during a host upgrade. Every `host-*` suite, `node-runtime-retention`, `node-runtime-service-references`, and the upgrade and replica suites that plan runtime retention pass.
