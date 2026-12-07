# ADR-0758: Rebind a delegation whose owner suite a commit deleted

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0471](../0471-keep-cross-host-knowledge-ownership-safe-when-hub-coordination-fails.md) (identity-preserving rebind), [ADR-0655](../../../knowledge/semantics/0655-give-a-repository-without-a-suite-a-default-knowledge-suite.md) (decision 2, which suite ID a rebind may replace)
Related: [ADR-0477](../0477-carry-delegation-bound-definitions-across-hosts.md), [ADR-0024](../../../execution/providers/0024-provider-neutral-project-verification.md), [fleet continuity](../../../../specs/background-knowledge-convergence/runtime/ownership-and-activation/continuity.md)

## Context

Background knowledge maintenance in `~/Lervo/argo` stopped on 2026-12-07. Its convergence delegation bound the owner suite `repository.docs`. The owner then merged argo #11 (`e7e94c5`), whose commit `a0f7d4e` deleted `.lervo/verifications/repository.docs.yaml`, the last file in that directory, because the script it ran was gone.

On every continuity cycle the owner's identity-preserving rebind (ADR-0471) re-read the bound suite to refresh its hash. A rebind may change no identifier except Lervo's default suite ID (ADR-0655), so it kept `repository.docs` and the read failed. The suite loader reported the missing directory as `verification_layout_invalid`, "not a safe real directory", which names an unsafe layout rather than a missing suite. `lervo doctor` showed `delegation_continuation_failed` with that code, and argo had no knowledge work after 12:35Z.

The rule that any changed identifier needs an owner-reviewed delegation exists so that Lervo never widens what a delegation may do. Here the owner narrowed it: a reviewed commit on the base branch removed the suite. Keeping the binding reaches nothing the owner wants; it only stops maintenance until someone reseeds by hand.

## Decision

1. **A commit's deletion of a bound owner suite is the owner's scope change.** During the rebind, a bound suite other than Lervo's default counts as deleted only when all of these hold: this checkout has no file for it, `HEAD`'s tree has no file for it, and a commit reachable from `HEAD` deleted `.lervo/verifications/<suite-id>.yaml`. A merge whose conflict resolution removed the file is such a commit: against its first parent it deletes the file, though no commit on either parent does. Git history is the only evidence. A suite that was never committed, that is committed but missing from the working tree, or that this branch never had (ADR-0477) is not deleted, and its binding stays.
2. **The rebind replaces a deleted suite with the suite seeding would bind now.** The successor follows the seeding order of ADR-0655: the latest `repository.default.vN`, then `repository.default`, then exactly one other owner suite, then Lervo's default. When no suite remains, the rebind installs `lervo.default.knowledge` exactly as a seed does, and binds it. When several unnamed owner suites remain, the rebind fails with `convergence_seed_verification_ambiguous`, because only the owner can choose among them. A successor that the delegation already binds is bound once.
3. **Nothing else may change.** Roles, roots, providers, ceilings, integration target, parent, reviewer, review time, and expiry keep their values, as in every rebind. The rebind is applied through the ordinary plan and apply path and recorded as `knowledge.convergence.delegation.continued` with action `rebound` and source `binding_refresh`. The previous and new plan hashes in that event show the change. No event, enum value, or field is added.
4. **A missing suite directory is a missing suite.** `loadVerificationSuite` reports a missing `.lervo/verifications` directory as `verification_suite_not_found`, the same code as a missing suite file. `verification_layout_invalid` remains for a directory that exists but is not a safe real directory: a file, a symbolic link, or a path that resolves elsewhere.

## Consequences

- argo, and any repository whose owner deletes its bound suite, keeps background maintenance on the next continuity cycle after the release, with no reseed and no owner step. For argo, nothing else remains in `.lervo/verifications`, so the cycle installs the default suite and binds it. `git status` then shows the default suite as untracked, like other installed definitions.
- A delegation still fails when a bound suite is only missing locally. Its finding now names `verification_suite_not_found` instead of an unsafe layout, which points to the real remedy: restore or commit the suite.
- Continuity reads Git history once for each bound suite that is missing. A suite that exists costs no Git call.
- Tests: `packages/repository-knowledge-runtime/test/deleted-owner-suite-rebind.test.ts` covers the default install with continuity recovering, a merge that removed the suite while resolving a conflict, the owner suite preferred over the default, the ambiguous case, and the two missing-but-not-deleted cases. `packages/verification/test/verification.test.ts` covers the missing directory and the unsafe ones.
