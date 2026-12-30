# Knowledge snapshot identity cache

`apps/cli/src/terminal-knowledge-snapshot.ts` stores a knowledge snapshot coordinate at `.lervo/state/cache/terminal-knowledge-snapshot.json`, separate from the repository stat-identity and knowledge lifecycle inspection caches.

The record contains schema version 1, repository revision, project ID, policy ID, and source snapshot ID. Reading catches parse and filesystem failures and requires schema version 1 and a source snapshot ID matching `ksnap_` followed by 24 lowercase hexadecimal characters. It does not enforce an exact property set. Reuse also requires matching the requested repository revision and loaded project and policy IDs.

The [shared runtime preparation contract](../../context-quality/runtime-preparation.md) requires reads to use a regular repository file, strict UTF-8, and at most 8 KiB. The cache retains one current identity bound to the exact repository revision, project, and policy.

A miss runs `snapshotConfiguredKeepingFiles`, in a hook and in the resident alike. It reads no unchanged file, but takes them from the kept readings of [ADR-1107](../../../../decisions/knowledge/maintenance/preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md), and the identity is that of a scan that reads every file. A cache of those readings that could not be stored is recorded, and `lervo application attention` shows it. Before cache publication, another terminal repository snapshot must match the requested revision, and then nothing the scan read may have changed since it was read. That confirming snapshot ignores the hook's snapshot deadline, so a prompt whose scan overran still publishes the cache for the next prompt. Persistence checks the cache ancestors, creates a private exclusive temporary file, synchronizes it, and replaces the current cache file. It removes its temporary file on failure and sweeps recognized regular temporary files from current and previous naming schemes before writing; unrelated entries remain untouched. Requested directory or file modes alone do not establish the safety or permissions of existing paths.

A linked worktree of a registered repository never reads or writes its own cache and never scans its own knowledge ([ADR-0633](../../../../decisions/execution/providers/hooks/0633-record-a-linked-worktree-in-its-registered-repository.md)):

- Its prompts use the registered repository's cached identity when the project and policy match, whatever revision the cache records. The resident keeps that cache warm after its commits.
- With no identity cached for the repository, `corpus_preparation` fails at once with `knowledge_inspection_failed` and the cause `knowledge_snapshot_not_cached` ([ADR-1012](../../../../decisions/execution/providers/hooks/1012-name-the-error-under-a-hook-failure.md)), and the prompt degrades instead of scanning until the hook deadline.
- Stop's detached prefetch and the ADE workspace warm-up hash the worktree's files. They compute the repository's identity only when none is cached.

Unsafe paths, oversized bytes, and persistence failures leave the freshly scanned identity available. A racing producer can lose its disposable temporary file without changing the computed result. These safeguards govern this knowledge-snapshot cache, not every repository snapshot or search cache.

Revision disagreement prevents publication, but the function still returns the scan's snapshot ID. This guard does not independently prove that every returned scan came from an unchanged repository.

A revision alone cannot see files that changed while the scan read them and were put back before the confirming snapshot. So `snapshotConfiguredKeepingFiles` also returns `stillHolds`, which is asked last. It observes each input of the scan again, as a scan that is reused does ([ADR-0582](../../../../decisions/distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md)): folder listings, file stamps, Git's revision and ignored paths, the policy, and the project. A stamp holds the time of the last change, which moves with every write, also with one that puts the old bytes back. A file whose last change is less than two seconds before the scan looked at it, or in the future, is judged by its bytes: they must give what the scan kept of the file, which is a hash, that it is no text, or that it is a generated page. A file that its path and size decide, such as an image or a file over the size limit, needs only its stamp. When anything moved, or cannot be observed, the ID is returned and not cached, and the next prompt makes it again from the kept readings.

Measured on 2026-12-30, in builds of a checkout:

- Files were changed and put back at random moments while the ID was made, 180 times for each build. A wrong ID was cached 47 times before this check and 0 times with it. A right ID was cached 82 times before and 44 times with it, because a file that was written and put back after it was read has a new stamp too.
- A file that comes and goes inside a scanned folder also prevents caching, even an ignored one, because the folder's listing moves. In a repository of about 300 files an ID was cached in 2 of 6 tries when that happened every 40 ms, and in 6 of 6 when it happened each second. A longer scan in a larger repository was not measured.
- After one edit in a repository of 12,288 files, the check took 149 ms of CPU time and 246 ms (medians of seven, at load 42), after 1.5 s of CPU time for the ID.

Two installed releases, 0.111.5 without the kept readings and 0.111.6 with them and without this check, ran `prefetch-context` in turns after each of six one-line edits in the same clone, at load 30 to 42. The median went from 11.8 to 2.8 s of CPU time, from 20.8 to 2.6 s of wall time, and from 598 to 346 MB of peak memory. The IDs were equal each time.

The cache stores coordinates, not source bodies, and is not a lifecycle-current receipt.

These safeguards reflect the supplied runtime implementation specification. This documentation reconciliation does not independently verify implementation bytes, successful cache publication, installed latency, or background lifecycle completion.
