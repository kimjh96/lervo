# ADR-0625: Prepare isolated candidate verification workspaces

- Status: `accepted`
- Decision date: 2026-09-28
- Amended by: [ADR-0450](../../knowledge/repository/canonicalization/0450-keep-background-knowledge-out-of-developer-flow.md)

## Context

The version-eight repository suite passed lint in an installed canonical candidate worktree but failed type checking because the detached worktree lacked workspace dependency links and built package declarations. The source root had these ignored local artifacts; Git worktree provisioning intentionally did not copy them. The candidate never reached its runtime shards.

## Decision

Keep version eight immutable. Version nine adds one bounded preparation command before the unchanged lint, typecheck, and four runtime shards. In an isolated Git worktree, preparation installs the frozen dependency graph from the local pnpm store without network access, then builds that worktree's packages, subject to the conditional reuse described below. The primary checkout retains its installed dependencies and built artifacts.

Preparation fails on missing offline packages, installation errors, build errors, or its 30-minute outer limit. It grants no provider or document-writing authority.

An exact reviewed delegation must bind the new suite hash. The integration ref must contain the repository source, scripts, and lockfile under test: dependency preparation cannot make an old base commit represent the current working tree.

## Verification and limits

The installed candidate's offline frozen install succeeded from the local store. Its build and the version-nine installed integration and normalization results must be observed separately. A primary-checkout quality result does not establish a passing isolated candidate.

## Responsibility review

The preparation script owns only isolated workspace dependency preparation and build. The suite file orders the existing checks after that command. Neither module changes the verification result contract or candidate integration authority.

## Current preparation implementation: conditional build reuse

`scripts/distribution/prepare-isolated-verification-workspace.mjs` may reuse a recorded build. It inspects `.git` in the current working directory:

- If `.git` is a file, run `pnpm install --frozen-lockfile --offline` with a 300,000-millisecond child timeout before assessing reuse.
- Otherwise, skip installation.
- A missing `.git` fails during inspection.

The script then skips the build for a change no later command needs it for ([below](#a-change-of-documents-alone-builds-nothing)). Otherwise it computes the build-input digest. Reuse requires both paths to exist:

- `apps/cli/dist/bin.js`
- `apps/node-runtime/dist/bin.js`

On a cache miss, it runs `pnpm build` with a 1,200,000-millisecond child timeout and records the marker only after a zero exit status. Spawn errors and nonzero or absent exit statuses throw. Child limits are separate from the suite's 30-minute outer limit. The script does not clean up or roll back partial build outputs.

### Input digest and marker

`scripts/distribution/lib/verification-build-cache.mjs` owns input selection, digest construction, and marker access. Git enumerates tracked and untracked nonignored paths. The helper excludes paths ending in `.md` or `.tsbuildinfo` and paths under `docs/`, `.lervo/`, or `.changes/`. These implementation exclusions do not independently prove that every excluded file can never affect a build.

The digest binds `process.version` and sorted, deduplicated path/content-hash pairs. Ordinary files contribute exact working-tree bytes. Symbolic links contribute `link:` followed by the link target text, not dereferenced target bytes. Paths missing at read time are skipped; other read errors propagate. The digest does not independently inventory ignored local dependencies or artifacts.

The helper writes `node_modules/.cache/lervo/verification-build.json` with `schemaVersion: 1` and `inputDigest`. Reuse requires the marker, existence of every requested output, and a parsed marker with a matching `inputDigest`. Marker read or parse failure returns a cache miss. The reader neither validates `schemaVersion` nor hashes output contents.

### Evidence boundary and fixture scope

A reuse message establishes only that the marker and existence checks passed. It does not prove unchanged output bytes, deterministic builds, a complete generated-output set, or a successful isolated verification suite. The source comment asserting that identical inputs cannot change outputs exceeds what these checks establish.

`scripts/distribution/test/verification-build-cache.test.mjs` contains fixtures for:

- Source and lockfile inclusion.
- Documentation and private-state exclusion.
- Rejection before recording a marker.
- Reuse after a documentation edit.
- Rejection of a missing required output.
- Invalidation after a source edit.

The supplied file contains no execution receipt. It does not test malformed markers, symlink behavior, output tampering, child-process timeouts, or installed suite acceptance. Those results must be observed separately before making corresponding verification claims.

## A change of documents alone builds nothing

Decision date: 2026-12-24.

**Cause.** Normalization and canonical integration change only documents and Lervo state, yet each verification paid for code it could not affect. On 2026-12-23 at 15:11Z this repository's first applied batch of three documents took 950 seconds to verify. The build took 492 seconds, because the build-input digest is new after every merge of code. The four test shards took 446 seconds, and each walked the module graph to report `No test files found`. The documentation check, the one command that read the batch, took 12 seconds. The seven verifications that failed at the documentation check that day first spent between 1 and 378 seconds on preparation. In the 97 minutes to 15:51Z the resident applied that one batch, and the pending normalization debt went from 1,367 to 1,366 because new documents arrived.

**Rule.** `scripts/distribution/changed-verification/built-workspace-need.mjs` decides once whether a change can reach anything that runs built or compiled code. It needs no built workspace only when all three hold:

- The commit the checkout started from is recorded, so the list of changed paths is complete.
- `static-verification-plan.mjs` says the change cannot alter lint or type checking.
- `verification-plan.mjs` ([ADR-0352](0352-escalate-opaque-runtime-changes.md)) names no escalation. Markdown inside a package, an app, or `scripts/` still builds and runs every test.

`scripts/distribution/prepare-isolated-verification-workspace.mjs` then installs dependencies and stops. `scripts/distribution/run-changed-runtime-verification-v8.mjs` prints its summary with mode `unaffected` and starts no Vitest.

**What counts as the change.** The stage that verifies has already committed: canonical integration commits its drafts first, so a comparison with `HEAD` finds nothing changed whatever the commit holds. The starting commit cannot be read back from the checkout either. The convergence view of the knowledge store is one linked worktree that moves with every base, and its `HEAD` log starts at a commit weeks old. So the code that makes or moves a checkout records it: `packages/repository-knowledge-runtime/src/verification-base.ts` writes the commit to `refs/worktree/lervo/verification-base`, a ref Git keeps for that worktree alone and removes with it.

- `packages/repository-knowledge-runtime/src/canonical-workspace.ts` records the provisioned base of a worker or integrator workspace.
- `packages/repository-knowledge-runtime/src/knowledge-store-view-sync.ts` records the view's new base before it registers it.
- `scripts/distribution/changed-verification/git-changes.mjs` compares the files with the recorded commit. Lint, type checking, and the test shards read the same list, so in these checkouts they check committed code too.
- `scripts/distribution/run-changed-runtime-verification-v8.mjs` also gives the recorded commit to Vitest (`--changed <commit>`). Vitest finds the changed files again by itself, so against `HEAD` a shard listed a committed source file and still selected no test. Suites older than version eight keep comparing with `HEAD`.

**When no base is recorded.** A primary checkout, an agent's own worktree, and a checkout made by an earlier CLI have none. The list is then what is not committed yet, as before, and the build and the test shards always run, because commits made there are unknown. A shard there selects tests for uncommitted code only, unless an escalation runs them all. The saving therefore starts with a CLI release that records the base. A recorded commit that Git cannot read fails the verification.

**What stays the same.** The suite, its hash, and the documentation check do not change, and `docs:check` runs from sources in a workspace that was never built. A test that reads a document through the filesystem was not selected before either; the pull request's checks run it.

**Limits.** This removes the cost per batch. It changes neither how many documents a batch may hold nor what counts as pending. A merge between two stages still restarts the obligation at assessment. The effect on the installed backlog is measured after a release with this change is installed.

## References

- [ADR-0624](0624-bound-test-deadlines-for-busy-host-shards.md)
- [Agent workspace specification](../../../specifications/execution/agent-workspaces.md)
