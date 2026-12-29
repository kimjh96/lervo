# ADR-1098: Start the release matrix beside the candidate's verification

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0593](0593-start-the-release-matrix-after-verification-and-prepare-on-linux.md), "The matrix follows a passed verification" (preparation starts both runs again, as [ADR-0569](0569-verify-the-release-matrix-before-merge-and-publish-its-exact-subjects.md) decided)
Related: [CLI version and release management](../../../distribution/cli-version-management.md), `pli_a8e16bcecaf02ae3bed8d8e2`

## Context

Since ADR-0593 the CLI release matrix of a prepared commit started only after its Code quality run had passed. The reason was cost: the repository was private, macOS minutes were billed at ten times the Linux rate, and 5 of 10 matrix runs belonged to commits that never merged.

Both have changed. The repository is public, so GitHub does not bill standard runners, and most candidates pass.

- **The wait.** Of the 25 candidates from 2026-12-25T08:19Z to 2026-12-29T02:45Z that have both runs, the matrix started a median of 45.4 minutes after Code quality did, and then took a median of 16.6 minutes. For 24 of the 25 the matrix was the shorter of the two.
- **What starting later saved.** Code quality ran on 68 candidate commits from 2026-12-22 on. 62 passed, 4 were cancelled, and 2 failed.
- **The last release.** For v0.110.0 the matrix ran from 02:44:54Z to 02:52:25Z on 2026-12-29, with the review and every other check already done.

## Decision

1. **Preparation starts both runs.** `release_verification_dispatch` dispatches Code quality and `cli-release-matrix.yml` for the exact prepared commit, each through `release_dispatch_once`. This covers the feature pull request and `lervo/release-cli`.
2. **No check changes.** The matrix has the same jobs on the same three systems. `wait-release.sh pr` still needs both runs of the exact head to pass before anything is tagged, and a tag still publishes only subjects that a passed matrix kept.
3. **Code quality's `release-matrix` job stays.** It starts nothing while a matrix of the commit is queued, running, or passed. It covers a commit whose preparation ended between the two dispatches. When the matrix failed first, it starts one more, and a wait that was already running has ended with the failure. Removing the job would change `code-quality.yml`, which holds every open pull request, and would make no release faster.

## Consequences

- **A release waits for the longer of the two runs, not for their sum.** With the times above that is a median of about 17 minutes less when runners are free. A crowded queue can take part of it back.
- **A candidate that fails or is replaced also runs its matrix.** That was 6 of 68 candidates. The matrix takes one Linux, one macOS, and one Windows runner at the same time, plus two short jobs before them, out of the 20 the account has.
- **A first failure of the matrix can go unseen.** When it fails before Code quality passes, the matrix that Code quality's job starts can pass, and a wait that begins after that reads only the pass. Before this decision nothing started a second matrix by itself. The failed run stays in GitHub's list of runs.
- **If the repository becomes private again,** the cost in ADR-0593 returns, and so does its reason. Revert this change then.
- **Rollback.** Revert the change. Code quality's job starts the matrix after a pass, as before.

## Verification

- `release-pull-request-workflow.test.mjs` runs the preparation against a repository fixture: a new preparation starts both runs for its commit, and a repeated one starts only what is missing.
- `release-preparation-workflow.test.mjs` checks the same calls in the script that prepares `lervo/release-cli`.
- **Not seen yet:** a candidate whose preparation started both runs on GitHub.
