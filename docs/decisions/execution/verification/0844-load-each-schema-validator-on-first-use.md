# ADR-0844: Load each schema validator on first use

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0503](0503-compile-schema-validators-at-build-time.md)
Amends: [ADR-0502](../../distribution/0502-bind-native-sync-assets-to-standalone-runtime-distributions.md) (the runtime inventory's file and manifest limits, and one validator member per schema instead of twelve and a fallback)
Amended by: [ADR-0857](0857-load-the-terminal-runtimes-validators-from-members-beside-it.md). The terminal hook runtime loads its validators from the same members, kept beside it.
Amended by: [ADR-1102](../../distribution/runtime-bundle/1102-load-only-the-running-commands-code-from-a-split-runtime.md). The limit of 1,152 files stays, but the split runtime's JavaScript members take far more than 128 of them.

## Context

ADR-0503 gave the shared CLI/Node runtime twelve validators in its main module and loaded the complete map, `repository-runtime-validators.cjs`, on the first lookup of any other schema. The complete map is 8.4 MB of JavaScript. A knowledge query validates a verification suite, whose schema was not one of the twelve. So the installed 0.102.7 evaluated the whole map on every query, 190 to 213 ms, as `pli_ca3a92cf` records, though the query used a few validators.

Adding that schema to the selected list would fix this query and leave the next one. The list was chosen by hand from observed journeys, and any command that reached a schema outside it paid for all 232.

## Decision

### The generator writes one module per schema

`packages/schemas/scripts/generate-validators.mjs` owns these files in `dist/generated`:

- `validators.js`, the complete map, unchanged for ordinary package, Hub, and terminal consumers.
- `coordinate-data-validators.js`, unchanged.
- `by-name/<schema>.js`, one ES module per schema. Its default export maps that one name to its validator.
- `validator-names.js`, the sorted list of schema names.
- `manifest.json`.

All of them come from one compilation of the complete catalog in canonical order, and the per-schema modules come from one esbuild invocation with one entry per schema. Each per-schema validator body is identical to its counterpart in the complete map.

The selection contract and `selected-validators.js` are removed. No list of names decides what loads.

### Names are bound by the manifest

The manifest's generator version is 5. Its `byName` object replaces `selected` and holds the schema names, a SHA-256 hash over each name and its module's hash, and the modules' total byte length. A name must match `^[a-z][A-Za-z0-9]{0,69}$`, the list must be strictly sorted with no two names equal when case is ignored, and it must hold exactly one name per compiled schema. So a name cannot leave `by-name`, and two modules cannot collide on a case-insensitive file system.

Verification reads the manifest first. It then requires `by-name` to be a real directory, not a link, holding exactly the expected files, each matching its recorded hash, and `validator-names.js` to equal the source the manifest's names produce. Generation replaces `by-name` whole after staging, so no module of an earlier set survives.

### The shared runtime loads a validator when its schema is first looked up

The distribution build emits one private CJS member per schema, `repository-runtime-validator-<schema>.cjs`. The runtime's validator map knows the generated names. The first lookup of a known name requires its member, checks that the export is a function, and keeps it for later lookups. A lookup of any other key behaves as a lookup on an empty frozen object. Loading stays synchronous and part of the calling operation.

The repository runtime inventory binds every member, and the build removes any `repository-runtime` member an earlier build left in the output directory, so the package holds exactly the inventory. The runtime module limit becomes 1,152 files: ADR-0503's limit of 1,024 schemas plus 128 other members. The inventory manifest limit is 256 bytes per file, above the longest formatted entry.

### Alternatives not taken

- A few grouped files would still load schemas a command does not use, and the grouping would be another hand-kept list.
- Building each validator from a source string at runtime would evaluate code from strings, which ADR-0503 forbids.
- One file with lazily evaluated functions would still make V8 read and keep 8.4 MB of source on every start.

## Failure and privacy

This change adds no event, repository state, user configuration, or telemetry claim. The manifest holds public schema names and hashes only.

- A schema name that fails the rules stops generation with `schema_validator_name_invalid`.
- A per-schema module esbuild did not emit stops generation with `schema_validator_output_invalid`.
- A linked or malformed `by-name`, or a module export that is not a function at runtime, fails with `schema_validator_artifact_invalid`.
- A missing, extra, or changed module, or a names file that does not match the manifest, fails with `schema_validator_artifact_stale`.

A missing or corrupt member fails the operation that needed it; validation never accepts input because a validator could not load.

## Verification

- Every per-schema function body equals its complete-map counterpart.
- The runtime map loads a member once, on first lookup, rejects a non-function export, and coerces keys as an object would.
- In a separate process, importing the runtime loads no member, validating one event loads only the event member, and comparing every schema against the complete map loads all 232.
- Artifact tests reject a changed, missing, linked, or extra module, a wrong names file, and names that are capitalized, duplicated, escaping, colliding by case, or empty.
- Clean-build tests compare all generated bytes, including every per-schema module, across absolute roots.
- The inventory test removes a stale member and keeps other files.

- Built CLIs of `3f9c1d09a` and of this change ran in 24 alternating pairs on one clone of this repository, as [the measurements](../../../evidence/quality/knowledge-query-validators-on-first-use.md) record. A query loaded twelve validator members instead of the complete map. On an unchanged repository, CPU time was 1,925 ms at p50 and 2,009 ms at p95 instead of 1,967 ms and 2,078 ms, lower in 18 of 24 pairs, with a paired median of −57.1 ms. Every run gave the same answer.

The installed release remains to be measured.
