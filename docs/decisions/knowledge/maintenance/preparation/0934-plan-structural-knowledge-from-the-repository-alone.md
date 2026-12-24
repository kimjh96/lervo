# ADR-0934: Plan structural knowledge from the repository alone

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0840](0840-read-the-evidence-window-apart-from-a-querys-scan.md)
Related: [ADR-0544](../../repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md)

## Context

Two paths build the same generated files. `lervo migrate knowledge` gives its scan the host's evidence: execution events and verification results. Background upkeep plans without it. The published documents under `docs/knowledge` were already equal, because their snapshot leaves evidence out. The three derived state files in `.lervo/state/knowledge/current/` were not: `inventory.json` listed every evidence source, `source-units.json` counted every evidence unit, and `impact.json` carried the snapshot of that scan. The structural generation manifest records the hashes of all three, so it differed too.

Each path therefore saw the other's result as out of date and planned to write it again. Evidence is what one host did, not what the repository holds, so a plan that covers it also gets a new plan ID whenever an event is recorded, with nothing in the repository changed.

The evidence was also most of the inventory. On one repository on the installed Mac, `inventory.json` held 82,809 sources in 25,224,446 bytes, and 72,712 of the sources were evidence. No reader used those entries. In nine installed repositories, no claim or relation was in an impact file, and no knowledge file cited an evidence unit.

## Decision

### The structural plan leaves evidence out of its scan

Every structural plan is built by `buildKnowledgeMigrationPlan` in `packages/repository-knowledge/src/compiler.ts`. Its first step is now `scanWithoutEvidence` in `packages/repository-knowledge/src/scan-without-evidence.ts`, which removes the `execution_event` and `verification_result` sources, their units, and what they added to the coverage and budget counts. This holds for a plan's own scan, for a scan shared between stages, and for the virtual scans of moves, splits, and bridges. A caller may still pass evidence; the plan does not depend on it.

Removing evidence after the scan gives the scan that never had it. Evidence is the last retention class (ADR-0544) and is skipped once repository files fill the file count, so it never takes a repository file's place.

### One module computes a scan's identities

The snapshot IDs of a scan were computed in four places, and only the scanner ignored the `deferred` mark of ADR-0831. `packages/repository-knowledge/src/scan-snapshot-ids.ts` now computes them for the scanner, the scan transforms, and `scanWithoutEvidence`.

### What does not change

Lint and queries still judge citations against the evidence they are given, as ADR-0840 describes, and a query finds the same concepts. Published documents keep their bytes.

## Consequences

- The first plan after an upgrade rewrites the three state files and the structural manifest once in a repository where the command wrote them last.
- `inventory.json` no longer lists evidence. The event store and the verification corpus remain the record of it.
- A claim or relation that cites an evidence unit reads as missing in `impact.json`, whichever path wrote it. Background upkeep already wrote it that way. Lint and queries given the evidence still find the unit.

## Verification

- `packages/repository-knowledge/test/structural-publication-evidence.test.ts` compares whole plans, with every operation, hash, and plan ID, for a scan with 30 evidence sources and one with none: within the limits, over the file count, and over the retained text. It also applies a plan made with evidence, checks that a plan made without it has nothing to change, and the reverse, and compares the hits of three queries after each.
- The installed inventory's 82,809 sources, with 265,521 generated units in the installed proportions, were timed seven times. Leaving evidence out took 73 ms at the median. Writing the state projections fell from 187 ms to 122 ms, and `inventory.json` from 25,224,446 to 2,875,957 bytes.

## Limits

The timing used generated units and one repository's inventory in a development build, not a whole plan and not the installed CLI. The two paths overwriting each other was read from the code and the installed files; the moment of an overwrite was not observed.
