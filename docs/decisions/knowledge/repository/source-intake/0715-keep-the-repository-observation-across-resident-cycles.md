# ADR-0715: Keep the repository observation across resident cycles

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0486](../../semantics/0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md) (the repository observation outlives the cycle that made it, for at most 30 minutes)
Related: [ADR-0706](0706-share-one-repository-scan-across-a-knowledge-worker-cycle.md), [ADR-0495](../../maintenance/0495-separate-fast-maintenance-status-from-expensive-verification.md), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

ADR-0706 cut the scans inside one worker cycle from 12 to 2. On 0.83.0, which carries it, the host knowledge worker on the owner's Mac still did not rest. Yuna read pid 71607 on 2026-12-04: 47 minutes 55 seconds of CPU in 3 hours 56 minutes, about 20% of a core, at 704 MB RSS. 0.81.1 had used about 43% at 844 MB.

The host log's cost scopes for the last 120 cycles named the remaining work. `lervo` ended every cycle in the same state, `attention_required` with `knowledge_lifecycle_blocked`, and ran 70 of them. One such cycle on 2026-12-04 took 183 seconds and 45 CPU seconds of process time. Its `convergence/discover` scope took 31 of those: two scans (16.3 seconds), six fingerprint checks (4.9 seconds), and three tool-ownership inspections with 24 `git log` calls. Every cycle repeated that work to rediscover the same blocked obligation.

The cycles were not caused by repository changes. From 05:35 to 05:45 UTC we read, every 30 seconds and without writing, the inputs of the resident's change fence in the `lervo` checkout. `HEAD` stayed at `ef43d799` and `git status` stayed the same in all 20 samples. The `terminal-skills/queue` directory changed 9 times, because each team turn queues its transcript there, and the team's events move the event head. Each change woke a full cycle.

ADR-0486 already splits discovery into a repository observation and an event half. The observation (the complete scan, byte capture, normalization and currency inspection, and the candidate list) is reused while the repository fence and the latest `knowledge.materialization.applied` event are unchanged; an appended event refreshes only the event half. The observation lived in `cycleScopedConvergenceDiscovery`'s closure, and every cycle makes a new one. So the reuse held within a cycle and was thrown away at its end, and the next wake observed the unchanged repository again.

## Decision

### The observation outlives the cycle

The resident keeps one repository observation per repository root for the life of the process. The next cycle's discovery reuses it under the key ADR-0486 already defines: the repository digest of `convergenceRepositoryDigest` and the latest materialization. Any difference in that key, an unreadable digest, or a materialization observes again. The event half still refreshes on every new event head, so obligations, settled dispositions, and acceptance stay exact.

The digest covers what the observation reads from the repository: `HEAD`, the index, the status and the metadata of every dirty path, the knowledge policy, the delegation's content hash, the candidate stores, the materialization transaction, the freshness findings and holds, and the owner-turn queue. A materialization, which can rewrite ignored generated state the digest cannot see, is in the key.

### Thirty minutes at most

A kept observation older than 30 minutes, or one whose recorded time is later than the clock, is observed again. Within one cycle, reuse already ignored inputs outside the fence; across cycles that would last as long as the repository stays unchanged, so the age bound limits it. At most 8 roots are kept per process.

### Only what discovery reads is kept

The observation no longer carries the scan. Discovery read the scan only for each source's classification and reason, when it records source dispositions. The observation now keeps a map from path to those two fields. The kept observation therefore holds no scanned content, and the disposition lookup no longer searches the scan's source list once per source.

## States, privacy, and failure meaning

No event, file, column, or failure code is added. The kept observation lives only in the resident's memory. It holds paths, content hashes, normalization records, currency reasons, and candidates, which the observation held before. Losing it, by a restart or the age bound, costs one observation.

## Consequences

| Measurement                                                               | Before         | After          |
| ------------------------------------------------------------------------- | -------------- | -------------- |
| Waiting fixture cycles 3 and 4 (`worker-cycle-scan-reuse.test.ts`), scans | 2, 2           | 0, 0           |
| `lervo` copy, waiting cycles after the first, `convergence` CPU           | 17.9 to 26.7 s | 0.9 to 1.1 s   |
| `lervo` copy, waiting cycles after the first, `convergence/discover` CPU  | 17.4 to 25.0 s | 0.24 to 0.25 s |
| `lervo` copy, waiting cycles after the first, whole-cycle CPU             | 28.4 to 41.6 s | 21.6 to 23.0 s |
| `lervo` copy, heap after GC between cycles                                | 126 to 132 MB  | 134 to 136 MB  |

The copy measurements ran the installed 0.82.0 bundle, with ADR-0706's scan sharing applied and then this change, on a copy of `lervo` whose provider is not admitted, so every cycle waits. The Mac's load average was between 16 and 33, so the CPU numbers are indicative. Cycles that failed with the `event_id_conflict` ADR-0706 fixed are left out. Keeping the whole scan instead of the per-source records held the heap after GC at 216 to 222 MB; the records cost about 5 MB.

On the copy the rest of a waiting cycle was freshness (9.5 to 15.3 seconds, two scans of its own) and owner-turn capture (5.8 to 6.1 seconds, one scan of its own). On the installed worker's `lervo` cycles freshness was `unchanged` at about 0.6 seconds and owner-turn capture about 2.4 seconds. Follow-up: let freshness and owner-turn capture reuse a kept scan across cycles the same way, with a test that a waiting cycle runs neither scan.

A waiting cycle still runs its event half, owner-turn capture, terminal skill observation, and practice, and a team's turns still wake it. Whether the installed worker now rests near idle while it waits must be measured after the release that carries this change, over 30 minutes, with the per-cycle scan counts from the host log.

## Verification

Each test below fails on origin/main.

- `worker-cycle-scan-reuse.test.ts`: a worker with no admitted provider waits in every cycle; with team events appended between cycles, its third and fourth cycles scan nothing (two scans each on origin/main).
- `baseline-discovery.test.ts`: a new discovery, as the next cycle makes, reuses the observation while the fence holds; it observes again after a repository edit and once the kept observation is 30 minutes old (the first and last fail on origin/main; the edit case guards the reuse).
