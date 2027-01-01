# ADR-1216: Let an advisory of the day fail only who changes the dependencies

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0800](../continuous-integration/0800-verify-the-ade-inside-the-required-check.md) (an advisory no longer fails every pull request that changes the ADE), [ADR-1120](1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md) (decision 1: a run that let an advisory stand publishes no ADE verdict)
Related: [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 6: a failed landing is halved), [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md), `pli_667071173722b184d1c48077`

## Context

The ADE checks job runs `cargo deny check`. Three of its checks, bans, licenses, and sources, depend only on the repository. The fourth reads the list of security advisories as it is that minute.

On two days of the last week a new advisory failed landings whose heads had not touched a dependency. RUSTSEC-2026-0740 failed #3036, #3037, and #3039, and RUSTSEC-2026-0752 failed #3339 and #3343. Every head of the five landed later without a change. Each failure halves the landing, so its heads verify again in smaller groups while the same advisory fails those too.

These five are the largest single cause among the nine landings, from 2026-12-29 to 2027-01-01, that had a failed job and held only heads that later landed unchanged.

## Decision

1. **Bans, licenses, and sources fail every run,** as before.
2. **An advisory fails a pull request or its landing only when that change touches the dependencies:** `apps/ade/Cargo.lock`, `apps/ade/deny.toml`, or a `Cargo.toml` under `apps/ade`. Otherwise it is the warning `ade_advisories_open`, and the job passes. The comparison is with the commit of `main` the run verifies the change on. When an advisory is open and that commit cannot be read, the job fails with `ade_dependency_base_unread`.
3. **Every other run fails on every advisory:** runs of `main` that check the ADE themselves, the daily audit, and the check that a release preparation starts for its candidate. They name no base. When a person's push starts a pull request run on a candidate, decision 2 holds there; an ADE candidate changes `Cargo.lock` with its version, so it fails on an advisory there too.
4. **A run that let an advisory stand leaves no ADE verdict to reuse.** Otherwise the next run of `main` on the same inputs would take that pass and not look.
5. **A check that could not look is neither.** `cargo deny` exits with 1 for an advisory and for a list it could not fetch, but writes a summary only when it reached its end. Without one the script asks again, three times in all, and then fails every run with `ade_advisories_unread`. Nothing passes on a list nobody read.

`apps/ade/scripts/check-dependencies.mjs` holds this. `pnpm ade:check` on a developer's machine names no base and stays strict.

## Alternatives

- **Moving the advisories to a workflow of their own.** It would say the same once a day, and a pull request that adds a vulnerable dependency would no longer fail.
- **Teaching the landing queue which failures come from outside.** It would need a list of such failures. The check itself knows what the change touched.
- **Ignoring an advisory by hand in `deny.toml`** when it comes. That is still the way to record a decision about one, but every landing would fail until someone did it.

## Consequences

- **An advisory is found later.** Before, the next pull request that changed the ADE failed on it. Now it takes a run of `main` that checks the ADE, which comes at least every six hours with a push, unless an earlier run on identical inputs passed before the advisory. Then the daily audit finds it.
- **`main` can still turn red from an advisory,** and no landing opens while it is. That blames no head, and it was so before.
- **A change to a `Cargo.toml` that adds no dependency still fails on an open advisory.** The check reads files, not their meaning.
- **Other causes outside a change stay.** A list that cannot be fetched three times in a row fails a landing whoever is in it. None of the nine failed for that. An unsteady test still halves a landing. ADR-1183, decision 9, runs a failed file again before its failure counts.
- **Rollback.** Revert the change. Nothing is stored.

## Verification

- `apps/ade/test/check-dependencies.test.ts`: an advisory with and without a base, a list that could not be fetched once or at all, and real Git for a changed lockfile, a nested manifest, another file, and an unknown commit.
- `scripts/quality/test/code-quality-workflow.test.mjs` and `ci-ade-receipt.test.mjs` beside it: only a pull request and its landing name a base, and a run that let an advisory stand publishes and writes no receipt.
- **Not seen yet:** a real advisory on a landing after this change.
