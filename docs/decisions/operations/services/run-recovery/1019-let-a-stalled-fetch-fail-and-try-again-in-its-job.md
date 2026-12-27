# ADR-1019: Let a stalled fetch fail and try again in its job

Status: `accepted`
Decision date: 2026-12-27
Amends: [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md)
Related: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), `pli_7a068269`

## Context

On 2026-12-26 the plan job of the CLI candidate's check (run 51980444619) started `git fetch` at 17:13:24Z. Git printed nothing more, and the job's five-minute limit cancelled it at 17:18:23Z. No test ran, and the release waited for a whole new attempt. The plan job of run 52026545618 ended the same way at 23:48:46Z, after 299 silent seconds.

`actions/checkout` already tries a failed fetch three times, with 10 to 20 seconds in between. It never got to, because Git waits without a limit for a server that keeps the connection open and sends nothing.

In 58 recent runs, 1,776 checkout steps passed. Half took 2 seconds or less and 99% took 13 or less. Three took 187 to 346 seconds, and every other one took 15 or less.

## Decision

**Git ends a fetch that moves under 1,000 bytes a second for 30 seconds.** Every workflow with a checkout, from `.github/workflows/code-quality.yml` to `.github/workflows/ade-release.yml`, sets `GIT_HTTP_LOW_SPEED_LIMIT: "1000"` and `GIT_HTTP_LOW_SPEED_TIME: "30"` in its own `env`. `actions/checkout` passes them to Git, sees the failure, and tries again in the same job.

- **Why 30 seconds.** It is twice the longest ordinary checkout step in the sample. Three tries and the two waits take at most 130 seconds of silence, which fits the shortest limit of a job that checks out.
- **Why in every file.** GitHub gives a called workflow none of its caller's `env`, and workflow files share no constants. A test compares them.

## Consequences

- A stall costs one job about 40 to 50 seconds instead of the whole run.
- A server that stays silent through three tries still fails the job, now with Git's own message.
- A fetch that is slow but moves more than 1,000 bytes a second is not cut off.
- A healthy server that stays silent for more than 30 seconds is cut off too. In a reviewed scene with 45 silent seconds, Git ended the first try after 32 seconds and the second one succeeded.
- The limits cover Git over HTTP only. Other downloads, such as `pnpm install`, keep their own.
- **Not proved yet:** no stall on GitHub has met these limits. The first retried checkout is the proof.

## Verification

`scripts/quality/test/checkout-fetch-limits.test.mjs` checks three things:

- every workflow with a checkout carries the same two limits;
- each job that checks out has time for three tries;
- Git ends a fetch from a local server that takes the request and never answers, with the time set to one second.
