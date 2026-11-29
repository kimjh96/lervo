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
3. **An install a live process or service may run stays.** Node resolves a link to the physical install. The Agent SDK, including its per-architecture `claude-agent-sdk-*` binary, loads lazily from the install's `node_modules`. So an ADE-spawned `lervo application serve`, or a Node service in a held repository that was never restarted, can still need install A after A, B, and C. Before pruning, retention reads `ps -axww -o pid=,lstart=,command=` in the C locale. For each process that may run Lervo (its command names `node`, `lervo`, or `claude`), it also reads what the process has open or mapped: `/proc/<pid>/exe`, `cwd`, `maps`, and `fd/*` on Linux, one bounded `lsof -Fn` on macOS. The CLI maps its native addons (`dist/native/*.node`) from its install, so this names the install it actually runs. Processes that ended or belong to another user are skipped. An install is kept when:
   - a process command or one of its open or mapped files names it;
   - a process started through `lervo` or `lervo-node` names it: the link's target if the process started at least 2 minutes after the link's last switch, otherwise both sides of the journal records around its start time;
   - a process started through `current` or the follower runtime link, which the journal does not record, named it: its current target after the last switch, otherwise every install that existed when the process started;
   - a Lervo service definition, systemd drop-in, or service configuration names it. These are read by the same collector that runtime retention uses.

   If `ps`, `/proc`, `lsof`, or a service definition cannot be read, install retention keeps every install and reports `references_unavailable`.

4. **Only the current download stays.** Rollback moves links and never reads a download. Re-applying a release downloads and verifies it again before the existing install is reused. So the only download kept is the one whose record's install the links run now. Every other release's download goes, including the previous release's.
5. **A rollback to a pruned install refuses.** Before its own record is written or any link moves, `--rollback <id>`, both the plan and `--apply`, checks every link it would restore. If a target lies in an install directory of this layout that no longer exists, it fails with `host_upgrade_activation_pruned`. With `--apply`, crashed `pending` records are reconciled first, as before, and that may already restore their links. The refusal therefore names those records in `reconciledActivations` and says only that the rollback switched no link. A target outside the layout is still left to the health gate. Rollback of the newest activation always passes this check, because its previous install is in the window.
6. **Node runtimes keep one recent other, plus any just materialized.** Runtime retention keeps `current`, rollback pins, and every runtime a live process or a service definition or configuration references. It also keeps the newest one other runtime (`RECENT_RUNTIMES_KEPT = 1`, `keepNewest: 1` in the plan) and every runtime modified within the last hour (`RUNTIME_MATERIALIZATION_GRACE_MILLISECONDS`). ADR-0579 materializes a launcher before writing the service definition that names it. A follower pass and an interactive `lervo upgrade` can each materialize one, so for that window the newest two runtimes may both be unreferenced. Keeping two recent runtimes would also cover that window, but it would keep about 350 MB more on every host indefinitely. The grace protects the window by time instead and costs nothing once it passes. The trade-off is that a runtime materialized less than an hour ago, then abandoned, stays until a later pass.
7. **Every host upgrade and every follower pass retires.** A successful `lervo host upgrade --from-release --apply` runs install retention under the host upgrade lock and then runtime retention once it releases the lock, whether it activated or found the host current. After each repository pass that is not interrupted, the follower does the same. That covers a release pass, a retry pass, and a converging pass. `lervo upgrade` keeps its `runtime_retention` stage unchanged.
8. **Retention never fails its caller, and never fails silently.** Every result reports `retention.installs` and `retention.runtimes` apart from the upgrade or pass they follow. `status: "ran"` means retention ran. `removed` lists what went, possibly nothing; for installs it also reports `remaining`, `bound`, and `keptForConsumers`. `status: "skipped"` means retention could not run and kept everything it had not yet removed. Its `reason` is one of:
   - `lock_busy`: another host upgrade, or a runtime operation, held its lock;
   - `journal_invalid`: the activation journal is unreadable;
   - `references_unavailable`: processes, services, or the links could not be read, or the runtime plan was deferred;
   - `removal_failed`: a removal failed; `removed` names what went before it;
   - `retention_failed`: any other error.

   `lervo host upgrade --apply` prints both lines and returns them in `--json`. The follower records the report in `lastPass.retention`, with `overBoundPasses`: finished passes in a row after which installs stayed above their bound or either side was skipped. `lervo host upgrade --follow --status` prints the report. After 3 such passes it adds the attention item `host_retention_over_bound`, also as `attention[]` in `--json`. More than 2 installs can be correct while a live process runs an old one, and the item says so instead of hiding it.

### Superseded test expectations

The two `rollbackActivation` cases in `host-upgrade.test.ts` pass unchanged, because the journal keeps 8 records and each rollback they make targets an install inside the window. `node-runtime-retention.test.ts` expected two recent runtimes to stay. Its fixture now retires runtimes 7 and 8 and keeps 9, and its 30-runtime backlog retires 28 instead of 27. `node-runtime-service-references.test.ts` now also retires runtime 8. Decision 6 supersedes those expectations; their fixtures date runtimes in 1970, outside the grace.

### State, failures and privacy

No event, journal field, or state file is added. `host-activations.json` is unchanged and may name installs that no longer exist. Those records still show history, and rolling one back refuses with `host_upgrade_activation_pruned`. Its details carry `activationId`, the link `path`, the removed `installDirectory`, and `reconciledActivations`. The owner can reinstall that release with `lervo host upgrade --from-release <tag> --apply`. Host upgrade results gain `retention`. Follower state gains the optional `lastPass.retention`, which readers of older state treat as absent. Both hold local paths and counts only. Process commands, start times, and open files are read in memory and never stored. Runtime plans report `keepNewest: 1`.

## Consequences

- WSL keeps 2 installs, about 150 MB instead of about 950 MB, and one download of about 4 MB instead of eight. It keeps `current`, the pinned runtime, and one other: 3 runtimes instead of 4, about 350 MB less.
- Removing an install is irreversible. Under ADR-0561 the window is the cross-check: the newest activation and the previous release stay, so the rollback the follower and the owner use is never lost. A rollback further back fails visibly instead of half-applying, and reinstalling the release reverses the removal. The `pruned` list is the notice.
- The first cleanup on a host comes from the first CLI carrying this change. The old CLI installs the new release and prunes with ADR-0571's rules. After the handover, the follower's next pass prunes with these rules.
- The runtime retention inventory costs about 1.5 to 3.3 seconds per call on WSL (release-to-fleet roadmap). A follower pass now pays it once more, against passes that take minutes. Process inspection took 132 ms on the Mac for 560 processes, 58 of them inspected with `lsof`.
- A process that predates the journal, or one started through `current`, keeps every install older than itself until it restarts. That is conservative. The attention item shows when it keeps retention above the bound.

## Verification

`apps/cli/test/host-install-retention.test.ts` covers two-release retention with only the current download kept, a working rollback of the newest activation, a pruned-rollback refusal in plan and apply that leaves links and the journal unchanged, runtimes and a stale install retired on a follower pass, and a runtime that a live process references being kept during a host upgrade. `host-install-consumers.test.ts` covers:

- an old install kept for a process started through the link, then removed once it is gone;
- an install kept because a process has it mapped;
- every install kept, reported as `references_unavailable`, when inspection fails;
- `ps` start-time parsing;
- both sides of a crash-left `pending` record kept, so its rollback works;
- a quick A, B, C followed by a C-to-B rollback that can itself be undone;
- a busy host lock reported as `lock_busy` in follower state, with the attention item after three passes. Every `host-*` suite, `node-runtime-retention`, `node-runtime-service-references`, and the upgrade and replica suites that plan runtime retention pass.
