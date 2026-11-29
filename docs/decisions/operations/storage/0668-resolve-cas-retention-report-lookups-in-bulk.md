# ADR-0668: Resolve CAS retention report lookups in bulk

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0660](0660-keep-cas-retention-due-until-the-store-settles.md) (the report lookup budget of a slice)
Related: [ADR-0584](0584-let-cas-retention-finish-a-pass-on-a-live-host.md), [ADR-0586](0586-release-superseded-stage-records.md), [ADR-0658](0658-name-what-stops-cas-retention-and-tombstone-what-it-prunes.md), [project CAS retention](../../../specs/background-knowledge-convergence/recovery-and-retention/project-cas.md)

## Context

On 2026-11-29 the WSL `~/lervo` checkout ran CLI v0.71.0, which includes ADR-0660. Retention ran a slice about every 50 s, but it removed nothing:

- `cas-retention-observation.json` refreshed each slice with `status: yielded`, `remaining: true`, `removedObjects: 0` and no stall.
- `cas-retention-scan.json` held 15,637 classified records, 5,609 eligible candidates and 45,379 file entries, every one complete. Classification and the reference walk had both finished, and the progress was persisted.
- The pass was stuck in its last step before the sweep: resolving SQL report references for reachable hashes that no CAS object holds. Three samples 50 s apart showed the report cache growing by exactly 64 entries a slice: 15,329, then 15,393, then 15,457. Every entry was an absence, because that event store keeps no reports. Each slice did advance, so no stall was counted.
- The event log's 139,370 events name 42,214 distinct hashes, and 30,193 of them are in no CAS object. About 14,700 still needed a lookup, which is about 230 more slices, or over three hours, before the first deletion. An event that names an absent hash again makes it due once more.
- The walk itself is cheap. Listing the 43,033 files of `.lervo`, 20.8 GiB in all, took 0.19 s on WSL. Outside the CAS, the 22,660 files hold 771 MiB. The largest directories are `state/search/linked-evidence-shadow-pilots` (5,227 files), `state/search/lexical-linked-uplift-v1` (4,729), `state/search/attempts` (3,565), `data/conversation/itg_discord01` (3,136) and `state/knowledge/current` (1,830).

The report budget was ADR-0584's: 64 lookups, 8 MiB and 100 ms a cycle, sized when a cycle ran once per change.

## Decision

1. **Report lookups are bounded by time.** One slice admits 16,384 report lookups, 64 MiB and 2 s. A lookup of an absent report is an index probe. Bodies keep their one-MiB limit.
2. **Report lookups outlive a pass.** A completed pass keeps `reports` instead of clearing it. A report body is immutable by its digest. An absence is looked up again whenever an event names that hash at a later sequence, as within a pass.
3. **Progress and stalls are unchanged.** Walk, classification and report progress were already persisted in the scan projection each slice. A slice that advances nothing still counts `read_budget_exhausted` toward the five-stall bound (ADR-0660). WSL's slices were not stalled; each advanced by 64 lookups.

## Consequences

- WSL's remaining 14,700 lookups fit in one or two slices instead of over three hours, and the 5,609 eligible candidates then reach the sweep.
- A store whose record classification takes many slices still deletes nothing until classification completes (ADR-0586). Sweeping the event log's own candidates in a partial pass meanwhile was designed and set aside: it is a second deletion path that needs its own review, and the budget alone clears WSL's backlog. It is recorded as a plan finding.
- The scan projection keeps report entries across passes, at most one per hash an event names, within its existing 200,000-entry and 32 MiB bounds.
