# ADR-0825: Abandon a repository observation for a waiting upgrade

Status: `accepted`
Decision date: 2026-12-17
Amended by: [ADR-0832](0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md) (freshness preparation and terminal skill observation yield too), [ADR-1043](../preparation/1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) (the reuse check sees an abort after every 256 paths), [ADR-1188](../cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md) (a discovery writes the kept caches, and the next one follows the kept scan)
Amends: [ADR-0587](../../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md) (a read-only discovery is abandoned like a provider call)
Related: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md) (upgrades go ahead at stage boundaries), [ADR-0486](../../semantics/0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md) (cycle-scoped observation), [ADR-0582](../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md) (scan reuse), [ADR-0715](../../repository/source-intake/0715-keep-the-repository-observation-across-resident-cycles.md) (observation kept across cycles)

## Context

On 2026-12-17, knowledge worker 54054 (CLI 0.99.1) held the Mac's full-cycle admission for the `lervo` repository from about 05:42Z. Each `lervo upgrade --apply` to v0.100.0 waited 15 minutes for that admission and failed with `knowledge_cycle_admission_wait_expired`. The cycle ended at 10:12:34Z with `knowledge_cycle_yielded_to_upgrade`, and the upgrade applied at 10:22:40Z.

The knowledge host log gives the cost scopes of that one cycle:

| Scope                | Calls | Wall time                |
| -------------------- | ----- | ------------------------ |
| Whole cycle          | 1     | 16,172.7 s (892.8 s CPU) |
| `convergence`        | 1     | 8,602 s                  |
| `discover` inside it | 2     | 7,662 s                  |
| `scan`               | 3     | 5,284 s                  |
| `scan_reuse_check`   | 3     | 1,633 s                  |

The knowledge host runs with `ProcessType` `Background` in its launchd property list, so a complete scan of this repository took about 29 minutes and one reuse check about 9 minutes. A commit during the scan repeats it, up to three times.

Under ADR-0574, a waiting upgrade stops the cycle at its next stage boundary. Under ADR-0587, a background provider call is abandoned within a second. Convergence discovery is neither. It runs inside `processKnowledgeConvergence`, before the first stage and again after the last, and no upgrade check runs inside it. So one discovery held the host for more than two hours with no boundary at which the cycle could yield.

Cause in one sentence: convergence discovery reads the whole repository with no upgrade check inside it, so under Background QoS one discovery outlasts many 15-minute upgrade waits.

## Decision

A resident cycle's convergence discovery listens for a waiting upgrade while it observes the repository, the same way a background provider call does under ADR-0587.

- `cycleScopedConvergenceDiscovery` takes the cycle's `UpgradePreemptionSource`. When it must observe the repository again, it opens an abort signal through `abandonProviderCallOnUpgrade`. The watch asks once when an admission signal is held and on every admission wake, or once per second otherwise.
- The signal reaches the complete scan as `RepositoryKnowledgeScanOptions.signal`. The scan checks it before each attempt, at each directory entry, before each file read, and after the read pass. The reuse check of ADR-0582 checks it at each directory listing and file stamp.
- An abandoned reuse check rethrows the abandonment. It does not answer that the repository changed, so it does not release the command's other kept scans.
- Discovery also checks the signal between the scan, the byte capture, and the normalization and currency inspection, and before each retry after `source_bytes_changed`.
- An abandoned observation is neither returned nor kept for later cycles. Discovery rejects with the upgrade preemption error (`knowledge_capacity_unavailable`), so the `source_bytes_changed` retry does not catch it.
- The resident worker ends the cycle with health `busy` and reason `knowledge_cycle_yielded_to_upgrade` when convergence rejects with that error. This is the result a stage-boundary yield already gives.

Discovery only reads, so abandoning it writes nothing and leaves nothing half-written. The next cycle after the upgrade observes the repository from the start.

One-shot callers, status reads, and practice paths call discovery without a preemption source. They keep their behavior.

### Rejected: release admission during discovery

Discovery could run outside the full-cycle admission. Its result describes the repository that the next stage changes, and [ADR-0484](../../../operations/services/0484-keep-upgrades-exclusive-with-background-knowledge-work.md) keeps upgrades exclusive with every stage. An upgrade that ran during discovery would leave a baseline of the repository before the upgrade. Abandoning keeps the exclusion and costs one repeated read.

### Not decided here: the scan's own cost

A complete scan reads the whole repository each time the fence or the materialization moves. That cost grows with the repository, not with what changed. It is a separate defect and is not fixed by this decision. Abandonment only stops the scan from holding an upgrade.

## States, privacy, and failure meaning

No event, field, failure code, file, or column is added.

- `knowledge_capacity_unavailable` from convergence discovery means an upgrade was waiting for the host's full-cycle admission. Nothing failed; the cycle's work stays due.
- `knowledge_cycle_yielded_to_upgrade` now also covers a cycle that yielded during discovery.
- An abandoned observation retains nothing. No source text is kept beyond what a completed scan keeps.

## Consequences

An upgrade that arrives during convergence discovery waits about one second plus the time to the next scan check, instead of the rest of the discovery. Estimated, not measured: 54054's cycle would have yielded within seconds of the first v0.100.0 upgrade wait instead of at 10:12:34Z.

The read spent before abandonment is lost. The next cycle reads again. Upgrades are rare, and one host abandons at most one discovery per upgrade.

A source-unit extraction pass between two checks is synchronous and is not interrupted. Its length is bounded by the files already read.

## Verification

- `scan-reuse.test.ts`: a scan whose signal aborts after it starts rejects with the abort reason. An aborted reuse check rejects with the abort reason and keeps the other kept scan of the same repository reused. With the rethrow removed, the second test fails; the first fails only with every scan check removed, since one check after the read pass is enough for it.
- `scan-abandon.test.ts`: the scan's own directory listings and file opens are counted, and its signal aborts inside one of them. Abandoned during the walk, the scan lists no further directory and opens no file; abandoned during the read pass, it opens no further file. With the listing check removed, the first test fails; with the read check removed, the second fails; with both removed, both fail.
- `baseline-discovery.test.ts`: a discovery whose scan runs until it is abandoned rejects with the upgrade preemption error once an upgrade waits, and the next discovery observes the repository again. The real resident worker, with an upgrade that starts waiting while convergence discovery scans, returns `busy` with `knowledge_cycle_yielded_to_upgrade`. With the worker's preemption branch removed, the cycle rejects instead.

Installed verification: after the release that carries this change, the next upgrade on the Mac records an admission wait under the 15-minute bound while a resident cycle runs discovery, as tracked in the [release-to-fleet roadmap](../../../../roadmap/operations/release-to-fleet.md).
