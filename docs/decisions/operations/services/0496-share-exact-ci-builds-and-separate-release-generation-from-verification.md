# ADR-0496: Share exact CI builds and separate release generation from verification

Status: `accepted`
Decision date: 2026-10-08
Amended by: [ADR-0522](0522-reuse-ci-verification-for-identical-content.md) (verification reuse for identical content), [ADR-0564](0564-prepare-the-release-inside-the-feature-pull-request.md) (one verification covers a prepared feature pull request), [ADR-0572](../../release/packaging/0572-commit-cli-release-metadata-only-when-a-release-is-prepared.md) (the build job checks or generates release metadata, and the shared build carries it), [ADR-0774](continuous-integration/0774-run-the-code-quality-tests-in-six-shards.md) (six test shards), [ADR-1162](merge-admission/1162-verify-the-distribution-before-a-release-candidate-exists.md) (every run whose pass reaches `main` checks the distribution, pending intent or not)
Amends: [ADR-0470](0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md) (CI), [ADR-0221](../../release/packaging/0221-reviewed-cli-release-preparation.md) (release workflow), [ADR-0085](../../distribution/0085-installed-cli-smoke-boundary.md) (`smoke:built-cli` uses the shared build instead of building the workspace), [ADR-0223](../../release/packaging/0223-base-bound-cli-release-completion.md) (release preparation keeps the completion inspection and drops the nested `pnpm check`)

## Context and authority

The owner approved the [CI redesign](../../../roadmap/operations/ci-cost-and-duration.md) after reviewing scope and estimates. The sampled ordinary pipeline used five builds and a median 81.4 runner-minutes. Full release preparation had an 84.08-minute median, including another whole-repository test run. Installation usually took twelve seconds; dependency caching was not the principal bottleneck.

Approval covers source implementation and local verification. Hosted rollout, observed savings, release tags, and npm publication retain separate evidence and authority boundaries.

## Decision

### Verification scope and aggregate result

Every ordinary PR and main push retains quality, commit, architecture, branding, natural-language, document-lifecycle, and base-bound release checks. Only a complete diff consisting entirely of Markdown under `docs/`, outside test/fixture directories, qualifies for `documentation_only`. Packaged READMEs, JSON, sidecars, runtime assets, source, configuration, release metadata, and unknown inputs select `full`. Git diff disables rename detection to evaluate both sides of moves. Missing ancestry or excessive changed paths selects full coverage without bypassing base-bound completion.

Explicit dispatch and daily audit force full coverage: minimum-Node typechecking, one build, manifest/SBOM verification, and four test shards with two workers each. A bounded duration profile changes only shard placement and the order in which a shard starts its files; every discovered file, including new files, occurs exactly once. The test isolation contract remains unchanged. A planning job resolves revision, scope, and reuse without installing dependencies. The build starts from that plan beside the quality checks; test shards and distribution checks also wait for quality to pass.

The `CI verification (lervo-ci-v1)` job runs after all required results are available, including after failure. Its version-1 receipt names the contract `lervo-ci-v1`, exact revision, workflow-run ID, coverage, aggregate disposition, and job results. `passed` requires the plan, quality, and every required job to succeed. `failed`, cancelled jobs, missing coverage, and unknown results block consequential release effects. Documentation-only success never claims a full test run.

Distribution smoke checks use the shared build on dispatch, daily audit, and every full run whose pass reaches `main` (ADR-1162). They retain attestation, built CLI/Hub/Node, standalone distributions, packed-consumer, isolated-registry, and knowledge-lint checks. A pull request that a landing verifies again leaves them to the landing. The prepared feature pull request, or the fallback candidate, receives them for its prepared bytes.

### Exact build transfer

One Linux build producer uploads a tar archive and version-1 receipt for three days. The receipt binds contract, source revision, platform, architecture, exact Node version, workflow/run identity, producer attempt, archive SHA-256, and allowed output directories. Consumers download from their own run and reject identity or digest mismatch, unknown directories, oversized input, traversal, links, and missing outputs before accepting restoration.

A failed-consumer retry may reuse an earlier successful producer from the same run. Different-run and future-attempt artifacts are rejected. A rerun producer replaces its same-run artifact. Restore validates destination parents and removes stale output files before extraction. Limits are 512 MiB per archive, 64 KiB per receipt, and 256 directories.

Upload only `apps/*/dist` and `packages/*/dist`, retaining executable modes. Never upload dependency stores, Git configuration, user state, credentials, or databases. Cross-platform matrix jobs still build on their own OS. A cache or receipt alone never establishes successful tests.

### Release generation and effects

Release preparation follows successful Code quality push runs on main or an explicit main-only retry. Before effects, a GitHub observer validates the current remote main SHA and the exact successful same-repository run, workflow ID, main branch, allowed event, aggregate job, and latest job attempts. Stale, failed, fork-origin, incomplete, and unsupported observations stop the write.

The non-cancellable, serialized generation job retains exact plan/apply, frozen installation, generated owners, rollback, release completion, allowed changed paths, and clean-worktree checks. It removes duplicate `pnpm check`. A matching existing candidate is revalidated instead of regenerated. Branch updates use an exact observed predecessor lease, including the absent-ref case; they never reset an unrelated ref with unconditional force.

Candidate PRs preserve every template section, report observed generation evidence, and leave full verification unchecked. Updates replace only a marked managed body block, preserving user-owned surrounding text. Missing or ambiguous ownership blocks reconciliation.

The workflow explicitly dispatches Code quality for the exact candidate and source base; a moved branch is rejected. Same-repository automated release-branch PR events delegate verification to that dispatch to prevent a second heavy route. Fork PRs with the same branch name retain ordinary verification. Successful or active matching dispatches suppress duplicates; failed or cancelled dispatches remain retryable.

Mandatory full verification of the generated candidate replaces whole-repository checks before candidate creation. Creation establishes a reviewable version proposal, not release readiness. After merge, tag creation independently requires the exact current main's full CI, all four shards, metadata, distribution checks, and aggregate success. Source, candidate, and merged-main success are not interchangeable. Under [ADR-0564](0564-prepare-the-release-inside-the-feature-pull-request.md), one dispatched verification of a prepared feature pull request covers the bytes that merge. Merged main reuses it only for the exact tree, and the tag still requires the exact main run. Exact tag replay and the three-platform handoff remain intact. No npm authority is added.

### Test time and module boundaries

Native-completion tests use an isolated test clock shared by the supervisor and managed CLI subprocess. It advances lease time without changing monotonic timers, production authority policy, or provider adapters. A child-process assertion proves both processes observed expiry. The protocol fixture owns provider simulation; the lifecycle test owns completion and recovery assertions.

CI classification, transfer, shard placement, and aggregate evidence belong to `scripts/quality`. Release admission and PR rendering belong to `scripts/release`. Workflow entrypoints translate events and invoke these owners. Receipts and timing profiles expose bounded repository identities, digests, counts, and durations, never credentials or user payload. No product runtime event or per-run tracked archive is introduced.

## Failure and verification

`ci_revision_mismatch` rejects stale dispatch. `ci_build_identity_mismatch`, `ci_build_digest_mismatch`, archive bounds/path/type failures, and missing outputs reject transfer. `release_main_superseded`, invalid CI identity/result, missing aggregate/full coverage, and unavailable exact CI reject Git effects. API failures propagate rather than grant authority.

Tests cover conservative classification, rename boundaries, unknown ancestry, stale dispatch, aggregate failure/cancellation, build roundtrip and modes, corruption and identity mismatch, deterministic shard coverage, exact GitHub admission, and honest PR evidence. Full-suite, source-quality, release, documentation, and hosted acceptance gates are recorded separately in the roadmap. Local success does not establish hosted savings or publication.

Rollback restores the prior full workflow graph. It never moves a tag or automatically replays an uncertain external effect.
