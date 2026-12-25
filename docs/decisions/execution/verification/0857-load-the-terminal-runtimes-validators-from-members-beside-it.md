# ADR-0857: Load the terminal runtime's validators from members beside it

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0503](0503-compile-schema-validators-at-build-time.md), [ADR-0844](0844-load-each-schema-validator-on-first-use.md), [ADR-0855](../../knowledge/store/0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md)

## Context

ADR-0844 let the shared CLI/Node runtime load each schema's validator on first use and left the terminal hook runtime with the complete map. That map was 5,974,335 of the 8,401,605 bytes of `dist/terminal-hook.js` at `238f1cec3`, above the 8 MiB bound. ADR-0855 raised the bound by 256 KiB until the runtime stopped carrying the map, as `pli_b3eb00b88070edd7a7197b3f`.

Every hook process paid for the map at start, whatever it validated. A hook evaluates all of the runtime, and V8 keeps its source for the life of the process.

## Decision

### The terminal runtime requires each validator from a member beside it

The terminal build redirects the schemas package's `#compiled-validators` import, and only that importer's, to `scripts/distribution/lib/terminal-runtime-validator-map.mjs`. The map requires `repository-runtime-validator-<schema>.cjs` from the runtime's own directory on the first lookup of that schema and keeps it, through ADR-0844's `createRuntimeValidatorMap`. These are the shared runtime's members, built once by `buildRepositoryRuntimeValidators` before both runtimes, and already in the package.

The build binds each member's SHA-256 into the map. A member whose bytes do not hash to the bound value fails with `schema_validator_artifact_invalid` before it is required, so a changed member is never evaluated. A missing member fails the lookup with the file system's error. Either way the operation that needed the validator fails; validation never accepts input because a validator could not load.

The build fails if the complete map contributes any byte to the runtime, the way it already fails for resident skill parsing.

### The runtime declares its members, and the store publishes exactly those

The runtime's banner gains a line under the native inventory: `// Validator members: sha256:<digest>`. The digest is the SHA-256 of the canonical JSON of each member's name and content hash, sorted by name. `terminal-runtime-members.ts` owns the line, the digest, and the rules for members: at most 1,024 of them, each a flat file name that is not `runtime-v2.mjs`, `runtime-v2.json`, or `native`, holding between 1 byte and 4 MiB.

The CLI build passes the member names to the CLI as `__LERVO_TERMINAL_RUNTIME_MEMBERS__`. When the CLI materializes the host runtime, it reads those members from its own `dist` and passes them with the runtime. `materializeHostTerminalRuntime` refuses members that do not match the runtime's declaration, and a runtime with no declaration takes no members. It writes them privately into the runtime directory beside `runtime-v2.mjs`.

`verifyPrivateTerminalRuntimeArtifact` reads every entry of a runtime directory other than the runtime, its manifest, and `native`, requires each to be a private regular file, and requires their digest to equal the declared one. A changed, missing, or extra member makes the host runtime unavailable, and the next materialization republishes it into a fresh directory, as for a changed runtime.

The launcher is unchanged. It still hashes the runtime and its native assets on every call. The members are checked by the store when it verifies an artifact, and each one by the runtime when it is first required, so a hook does not hash 9.7 MB of members it does not use.

### The bound returns to 8 MiB

`terminalHookRuntimeMaximumBytes` in `@lervo/runtime-security`, which the runtime store, the CLI build, and the release manifest all read, is 8 MiB again. The runtime is 2,443,980 bytes after this change. Since 2026-12-23 it also holds the event writer coordinate's branches ([ADR-0503](0503-compile-schema-validators-at-build-time.md#owned-coordinate-json-parsing)) and is 3,034,932 bytes; a coordinate read loads no member.

### Alternatives not taken

- Keeping only the validators whose names the hook's source mentions would keep about 200 of 232, because event redaction reaches every payload schema.
- Compressing the map into the runtime and building validators from it at start would evaluate code from strings, which ADR-0503 forbids.
- Listing the members as native assets would make the launcher hash all of them on every call.
- Loading the members from the CLI's installation would let a runtime run against another CLI's validators.

## Failure and privacy

This change adds no event, repository state, user configuration, or telemetry claim. The banner and the members hold public schema names, validator code, and hashes.

- Members that break the rules fail with `knowledge_source_unsafe`; materialization reports them as an invalid host terminal runtime, and verification as an unavailable one.
- A member whose bytes differ from the build's fails its first lookup with `schema_validator_artifact_invalid`.
- A runtime whose bundle holds the complete map stops the build.

Disk use grows by about 9.7 MB for each runtime directory, and the store keeps two.

## Verification

- Package tests: the digest ignores order and binds names and bytes; invalid members are refused; a runtime matches exactly its declared members, or none; the store publishes them privately; a changed, missing, or extra member makes the runtime unavailable and is republished; members a runtime does not declare are refused. Removing the store's match or the trust check fails these tests.
- The schemas package's validation facade, bundled with the terminal plugin and run with `--disallow-code-generation-from-strings`, loads no member on import and only the event member for an event, with the same results as the facade itself; a changed member that still exports a validator fails with `schema_validator_artifact_invalid`, and a missing one with `ENOENT`. Removing the hash check fails this test.
- Two terminal builds produce the same runtime bytes, and its third line declares the members.
- Alternating runs of four hooks, before and after, are [recorded](../../../evidence/quality/terminal-runtime-validator-members.md). At p95, `PreToolUse` took 87 ms instead of 196 ms and `UserPromptSubmit` 164 ms instead of 284 ms, and each hook's resident set at exit was 72 to 76 MiB smaller.

The installed release remains to be measured.
