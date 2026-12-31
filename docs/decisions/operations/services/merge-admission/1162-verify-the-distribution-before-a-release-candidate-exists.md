# ADR-1162: Verify the distribution before a release candidate exists

Status: `accepted`
Decision date: 2026-12-31
Amended by: [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (decision 1: a landed push leaves the checks to its landing)
Amends: [ADR-0496](../0496-share-exact-ci-builds-and-separate-release-generation-from-verification.md) ("Verification scope and aggregate result": which runs check the distribution); [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md) ("Distribution on pull requests without pending intent"); [ADR-0690](../../../release/packaging/0690-run-full-tests-on-pull-requests-that-carry-release-intent.md) (its rule that distribution runs only when no intent is pending)
Related: [ADR-0088](../../../distribution/0088-packed-cli-consumer-installation.md), [ADR-0522](../0522-reuse-ci-verification-for-identical-content.md), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md), `pli_c096d1d4d3a31577a2af0261`

## Context

The distribution checks install the packed CLI as a consumer does. A run skipped them while a release intent waited in `.changes/`, because the release candidate would run them. `main` holds such intents nearly all the time: none of the 315 pull request and push runs counted below ran them. In practice only the candidate and the daily audit did.

#3149 reached `main` on 2026-12-30T23:44:53Z, after that day's audit. It changed what makes the event store, and the packed check still relied on the old way. Candidate 54229d62e9 showed the failure within two hours, on three platforms and in Code quality. The release then waited for a fix, its landing, and a new candidate.

## Decision

1. **A run whose pass reaches `main` runs the distribution checks, whatever waits in `.changes/`.** These are pushes to `main`, landings, release candidates, reverts of the main guard, and pull requests whose branch is unknown. Dispatched and scheduled runs keep them.
2. **A pull request that a landing verifies again leaves them to the landing.** This is the line ADR-1159 draws for tests. It holds without pending intent too.
3. **A change of documentation alone still skips them.**

The plan (`scripts/quality/lib/ci-verification-plan.mjs`) decides this and names it `distribution`. The required check fails when a planned distribution job did not succeed, so such a landing does not merge and is halved (ADR-1047).

## Alternatives

- **Run them on every pull request.** The author would hear at once, but 198 more runs of the measured day would start the job, for a kind of failure seen once there.
- **Run them only on `main`.** The break would already be on `main`. A push could no longer reuse its landing's build either, because ADR-0522 reuses a build only together with every distribution check the push needs.

## Consequences

- **Cost.** From 2026-12-30T02:00Z to 2026-12-31T02:00Z, those 315 runs took 25,743 job minutes in their last attempts. 24 pull request runs that merge themselves and 17 pushes built the workspace and would have started the job. It took 146 seconds on average in the last six daily audits, so that is about 100 minutes a day, 0.4%. The job runs beside the test shards.
- **The checks work with pending intents.** Those six audits, 2026-12-25 to 2026-12-30, ran them on `main` with 4 to 10 intents, and all passed.
- **An author hears of a break from the landing,** and the other heads of that landing wait for its halves.
- **The main guard sees these failures on a push to `main`.** It reruns the first one, and a second marks `main` red and opens a revert (ADR-0725), as for the build.
- **Linux only.** macOS and Windows still install the packed CLI first in the candidate's release matrix.

## Verification

- `scripts/quality/test/ci-plan.test.mjs`: the plan step asks for the checks on each kind of branch of decision 1 and on a push to `main`, and not on a branch that lands.
- `scripts/quality/test/ci-verification-plan.test.mjs`: a landing with a pending intent asks for them.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the job and the reuse step follow the plan's answer.
- **To measure on `main`:** the job's runs and minutes on the first full day after this merges.
