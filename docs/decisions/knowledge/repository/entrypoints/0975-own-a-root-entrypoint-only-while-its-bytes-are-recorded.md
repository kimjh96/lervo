# ADR-0975: Own a root entrypoint only while its bytes are the recorded generation

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0872](0872-plan-the-instruction-bridge-after-migration-creates-agents.md)

## Context

Structural migration creates a short `README.md` and `AGENTS.md` when they are missing, starts each with a marker line, and records their hashes in the structural generation manifest. Three places then decided whose file it was, each in its own way:

- The scan dropped every root entrypoint that starts with the marker, whether or not a record names it.
- The scan also dropped every recorded path, whatever its bytes are now.
- The write plan and the instruction bridge compare the bytes with the recorded hashes.

The manifest is local state that Git ignores. The entrypoints are committed. So another checkout of the same commit has a marked file and no record: the scan says it is Lervo's, and the write plan and the bridge say it is not. With store authority ([ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)), convergence always runs in such a checkout, the store view.

On the installed Mac, `kimjh96.github.io` moved to store authority in commit 78762a7 on 2026-12-24. From 2026-12-24T13:07Z to 2026-12-25T18:31Z its knowledge host log records 93 failures with `knowledge_reconciliation_conflict`, on 0.105.17 to 0.105.20. A clone of that commit gives the same failure from the bridge plan. Its migration plan is `blocked` there with `existing_bytes_are_not_a_recorded_lervo_generation` for `AGENTS.md`, which the lifecycle reports as `knowledge_lifecycle_blocked`.

## Decision

A root entrypoint is Lervo's only while its bytes equal a generation this checkout recorded. Otherwise the repository owns it.

- The scan no longer reads the marker. A marked entrypoint without a record is an included source like any other.
- `repositoryOwnedEntrypoints` names the recorded `README.md` or `AGENTS.md` whose bytes match none of the recorded hashes. Both readers of recorded paths, the compiler and the lint and query scan, leave those paths out, so the file is an included source there too.
- For an entrypoint the repository owns, migration keeps the bytes (`preserve_user`) and the bridge binds them. Only the managed route block in `AGENTS.md` is still refreshed, by the layout migration, as in every other user-owned `AGENTS.md`.
- A missing recorded entrypoint is still Lervo's to create.
- A link at an entrypoint's path is not judged by what it points to. Migration keeps the link and its target (`preserve_user`), and the bridge refuses it with `knowledge_source_unsafe`.
- What the bridge accepts does not change: an included instruction source or an exact recorded generation.

This changes one case in ADR-0872: a plain `AGENTS.md` with the marker and no record is now included, so the bridge no longer refuses it.

## Consequences

- In a checkout without a record, a later Lervo version no longer rewrites generated text outside the managed block. For bytes of an earlier generation it could not before either: the plan was blocked. For bytes equal to the current generation it could: that checkout then recorded them as its own, and now it leaves them to the repository.
- A checkout that holds the record regenerates the entrypoint only while its bytes are recorded. When another checkout, such as the store view, refreshes the managed block and that commit arrives here, the bytes match no record. The repository then owns the file here too, and only the managed block is refreshed from then on.
- Two checkouts of one commit, one with the record and one without, scan different sources and so have different snapshots. The one without reads `README.md` and `AGENTS.md` as documents of the repository, and normalization there lists `AGENTS.md` as pending.
- A person who edits a generated entrypoint owns it from then on. Before this, the migration was blocked until the edit was undone. Until the next migration replaces the manifest, lint still reports `generated_output_modified` for that edit.
- The two entrypoints are read once more for each scan that has a record of them. Other recorded paths are not read.

## Failure and privacy

No event, field, or failure code is added, and no file is written that was not written before. The stored file readings lose one field, so their schema version changes and each checkout reads its files once more after the upgrade.

## Verification

- `generated-entrypoint-ownership.test.ts` covers a marked file without a record, the managed block refresh in it, a recorded file a person edited, and a recorded file with its recorded bytes. Before this change the first three fail. It also covers bytes equal to the current generation without a record, a link, a missing file, and each reader of the recorded paths for both entrypoints.
- On a clone of `kimjh96.github.io` at 78762a7, the bridge plan went from `knowledge_reconciliation_conflict` to `current` and the migration plan from `blocked` to `ready`. The layout plan holds one managed block update of `AGENTS.md`. Planning changed no byte of `AGENTS.md`.
- Installed verification: on a build with this change, that repository logs no further `knowledge_reconciliation_conflict`. Not measured yet.
