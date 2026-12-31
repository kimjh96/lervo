# Observation and source cache

## One observation per full cycle

`processKnowledgeConvergence` replays canonical convergence history once per event head and reuses the projection for discovery, dependency resumption, outbox reconciliation and status. Any append forces a fresh replay.

When no delivery was claimed and the event head is unchanged, closing status reuses the opening baseline. The runtime host reuses a discovered baseline for later dependency checks while the repository digest and event head remain unchanged.

Baseline discovery captures source bytes once, bracketing capture with the repository digest. It reports `source_bytes_changed` when the digest moved. That capture awaits its Git processes and gives other repositories' work a turn after every 64 files ([ADR-0894](../../../../../decisions/knowledge/maintenance/cycle-observation/0894-wait-for-git-without-holding-the-other-repositories.md)); the bracketing digests catch a change that lands in between. The knowledge scan beside it follows the one the view kept: it reads the files that changed, came, or went, and takes what the others came to from the caches ([ADR-1188](../../../../../decisions/knowledge/maintenance/cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md)). `inspectRepositoryKnowledgeCurrency` accepts that scan with its kept readings. `snapshotHash`, `policyHash`, `debtDigest` and every event payload are computed exactly as before.

## Private source hash cache

`.lervo/state/knowledge/source-hash-cache.sqlite` has one table: `sources(path, size, mtime_ns, ctime_ns, ino, hashed_at_ns, sha256, kind)`. Complete captures consult it for ordinary files. Symbolic references are never cached.

A hit requires an exact `(path, size, mtimeNs, ctimeNs, ino)` match. Entries whose modification or change time falls within two seconds before hashing are rejected as racy. Misses read through the same no-follow checks, then hash and upsert the result.

Each complete capture prunes absent paths. The table holds at most 50,000 rows and is cleared when it exceeds that bound. The `ctimeNs` key extends the ADR's `(path, size, mtimeNs, ino)` so a same-size rewrite followed by restoring `mtime` still misses.

Source paths already appear in private baselines. The cache holds hashes but no bodies, uses mode `0600`, and is never tracked.

An unreadable or corrupt database is deleted and rebuilt once, then bypassed for that capture. Cache failure never changes capture output: cached and uncached output is byte-identical.

## Repository observation across event appends

[ADR-0486](../../../../../decisions/knowledge/semantics/0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md) refines the complete-baseline reuse rule above by splitting cycle-scoped discovery into two parts:

- The repository observation contains the scan, source capture, normalization inspection, currency inspection and candidates. It is reused while the repository fence and the latest `knowledge.materialization.applied` event are unchanged.
- The event-derived part contains historical obligations, settled dispositions and acceptance. It refreshes on every new event head.

An ordinary stage or assignment event therefore requires fresh event-derived information without repeating the repository observation. The unchanged-event-head condition above governs reuse of the complete baseline, not reuse of its repository observation alone.

A materialization always invalidates the repository observation because it can rewrite ignored generated state that the repository fence cannot see. Repository changes likewise require a fresh observation. This separation preserves source-capture fences, digest computations and cache guarantees; reuse establishes no new verification or currency claim.
