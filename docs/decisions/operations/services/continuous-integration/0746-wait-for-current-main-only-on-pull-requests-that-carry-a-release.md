# ADR-0746: Wait for current main only on pull requests that carry a release

Status: `proposed`
Decision date: 2026-12-06
Amended by: [ADR-0750](0750-refresh-a-kept-release-candidate-once-from-the-release-wait.md) (the strict release candidate wait refreshes the candidate once)
Amends: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 3: the release wait asks the same of the same pull requests), [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md) (exit 3 `stale` only for a head that carries a release preparation), [ADR-0572](../../../release/packaging/0572-commit-cli-release-metadata-only-when-a-release-is-prepared.md) (the guard against `release_artifact_mismatch` after an untagged release merge)
Amended by: [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (the bot's CLI preparation is judged without current `main`), [ADR-0749](../../../release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md) (a stale head carrying the bot's ADE preparation reruns the ADE workflow), [ADR-0788](0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (the bot's ADE preparation is judged as it is), [ADR-0803](../../../release/packaging/0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md) (no in-PR ADE workflow remains to rerun)
Related: [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [ADR-0588](../../../release/packaging/0588-generate-release-metadata-for-pull-requests-before-the-release-tag.md), [fleet release deployment](../../../../distribution/fleet-release-deployment.md), `pli_d4dcd18a`

## Context

ADR-0725 turned the `strict` branch protection setting off because `main` moved faster than pull requests could be brought up to date, and kept the up-to-date requirement only for pull requests that carry a release (decision 3). The release skill's wait did not follow it. `wait-release.sh pr` ended with exit 3 whenever a head did not contain current `main`, whatever the head carried.

- **The same starvation came back.** On 2026-12-06, #1279, #1316, and #1325 ended three waits within 15 minutes, at 17:03Z and 17:16Z, while `main` moved. Juno updated each branch, which started each pull request's checks again.
- **Main gained nothing for it.** A pull request run that tests only what the pull request affects publishes no tests receipt (ADR-0725, decision 1), so `main` cannot reuse it, whether or not the head contained `main`. Main runs its own full suite and the main guard marks a red `main` (decision 2). #1331, #1334, and #1327 merged 2, 23, and 42 commits behind `main`, and `main` stayed green.
- **A release still needs it.** A release candidate verified against an older `main` merges a tree nobody checked, and `main` then checks release metadata exactly until the tag exists. That is how #1153 deadlocked tagging (ADR-0725, Context).

## Decision

`wait-release.sh pr` ends with exit 3 only when the head adds a `chore(cli): prepare release` or `chore(ade): prepare release` commit over its base and does not contain the base.

- **Reading it.** One compare request (`repos/{owner}/{repo}/compare/<base>...<head>`) returns the comparison status and the number of the head's commits whose message starts with either subject. `ahead` or `identical` passes. `behind` or `diverged` ends with exit 3 when that number is above zero, and passes when it is zero.
- **By subject, not author.** ADE preparation commits are made by the owner's account, and CLI ones by `lervo-release[bot]`. A lookalike subject by anyone else makes the wait stricter, never looser.
- **Every other head is judged on its base.** Its own pull request checks decide, then main's full check decides after the merge.
- **The release candidate stays strict.** `wait-release.sh release-pr` still requires the candidate to contain current `main`, because it is a release by definition. ADR-0750 has it refresh a candidate that lacks `main` once.
- **Failure meaning.** A comparison whose status or count cannot be read is not judged: the wait keeps waiting and ends with exit 2 at its time limit, reporting freshness as unknown.
- **The way back.** On exit 3, rerun the preparation of a pull request that carries a CLI preparation (`gh workflow run release-pull-request.yml -f pull_request=<number>`), or run `gh pr update-branch <number>` for a preparation committed by hand ([ADR-0749](../../../release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md), [ADR-0803](../../../release/packaging/0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md)), then wait again.

## Consequences

- A feature pull request is no longer sent back to update when `main` moves during its wait. Its checks run once for its head.
- A feature pull request can merge on a base that differs from current `main`. A conflict between the two shows up on `main`'s full check, and the main guard handles it (ADR-0725, decision 2). Since [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), a push to `main` that changes a path the pull request changed, or a file every verification reads, holds its required check until its run passes on the new `main`, so the main guard sees only the conflicts that selection misses.
- ADR-0572 named this wait's freshness check as what keeps a pull request verified in `generated` mode on an older base from merging after a release merge whose tag does not exist yet, which fails `main` with `release_artifact_mismatch`. That guard is now the tag hold of ADR-0588: the wait holds a passed unprepared head until `main`'s CLI version has its `v<version>` tag, whatever base the head has.
- The merge gate of ADR-0725 decision 3 and this wait now agree on which pull requests must be up to date. The gate also requires that the CLI preparation was made by the bot; the wait does not, which only makes the wait stricter.

## Limits

- The count reads up to 250 commits of the comparison, the GitHub compare limit. A head that adds a preparation after more than 250 other commits would pass the wait; the merge gate of ADR-0725 still refuses it.
- The wait reads one head. A head that moves during the checks is judged again, as before.

## Verification

- `scripts/release/test/deploy-release-wait.test.mjs`: a head without a release preparation passes behind or diverged from its base; one that adds a CLI or ADE preparation, by subject, ends with exit 3 and names the way back; a subject that only mentions a preparation passes; a diverged head without a preparation still waits for `main`'s release tag; an unreadable comparison keeps waiting; a release candidate must always contain `main`.
- Mutations that require every head to be current, apply this rule to the release candidate, ignore the count, match only the CLI subject, or drop the subject's anchor each fail at least one test.

## Rollout

1. The script, the skill, and the fleet deployment document change together in one pull request (Sena).
2. No CLI release is needed: the release skill runs from the repository.
