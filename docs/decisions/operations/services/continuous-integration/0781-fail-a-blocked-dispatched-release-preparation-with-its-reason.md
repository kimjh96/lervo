# ADR-0781: Fail a blocked dispatched release preparation with its reason

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (a blocked source admission is visible), [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (how a fallback train gets a fresh candidate)
Amended by: [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (decision 3: `release_tests_cancelled` replaces `release_tests_superseded`), [ADR-1192](../merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md) (decisions 1 and 2)
Related: [CLI version and release management](../../../../distribution/cli-version-management.md), [deploy-lervo-release](../../../../../.agents/skills/deploy-lervo-release/SKILL.md), `pli_2835db0e`, `pli_fa9fe4b1`

## Context

Release preparation admits its source with `check-release-ci.mjs --plan`. The step writes `status` and `reason` to its outputs, and every later step runs only when `status` is `ready`. The step itself never failed, so a blocked run ended green with nothing prepared.

On 2026-12-08 the open `lervo/release-cli` candidate #1491 was prepared from `27376825a` and lacked four later merges. Preparation keeps an open candidate while `main` moves (ADR-0712), so only a dispatch refreshes it. Dispatched run 48028960209 printed `{"status":"blocked","reason":"release_exact_ci_not_found"}` and ended `success`. Its source is `main`'s head, `ad248f954`, and that commit had no passed push run of Code quality. On a `main` that merged four pull requests within one minute (09:36Z), the gate of ADR-0741 cancels each push run as soon as a newer commit lands, so the head rarely has one. The operator read a green run and waited for a candidate that never came.

## Decision

1. **A blocked dispatched preparation fails.** When `GITHUB_EVENT_NAME` is `workflow_dispatch` and admission is not `ready`, `check-release-ci.mjs --plan` prints an `::error` annotation titled `Release preparation blocked` that names the reason and the source commit, and exits 1. Someone asked for this preparation, so its run is red. The step's outputs stay as before, so no later step runs.
2. **A blocked preparation after a main check warns.** After a Code quality `workflow_run`, a block is routine: a later passed check prepares instead. The step prints a `::warning` annotation with the reason and stays green.
3. **The error names the way that works.** For `release_exact_ci_not_found` and `release_tests_superseded`, the error adds that a dispatch prepares only from `main`'s head after its push run passed, and that closing a stale `lervo/release-cli` candidate lets the next passed `main` check prepare from its own commit. Other reasons, such as `release_revision_not_on_main`, carry no such hint.
4. **The release skill names that way.** A fallback train whose open candidate lacks merges it needs closes the candidate with a comment instead of dispatching while `main` is busy. Pinned dispatches with `pull_request` and `head` are tag-only and skip this admission, so they are unchanged.

The workflow test pins the admission step's id and forbids `continue-on-error` on it, so the failure cannot be hidden again.

## Consequences

- A dispatched run that prepared nothing is red, and its annotation says why. `wait-release.sh release-pr` already ends with `preparation failed` when the newest preparation failed before any candidate exists, so the wait reports it instead of timing out.
- Runs after a main check look as before, with one warning line when blocked.
- Closing a stale candidate discards its preparation commit. The next candidate is prepared from scratch, including the darwin native build when no verified build of the same inputs exists.

## Limits

- This does not let a dispatch prepare from an older verified commit of `main`. Accepting a source commit as a dispatch input would run scripts from that commit with the workflow's write token before admission checks it, so it needs its own guard and is not part of this decision.
- A `main` whose every push run is superseded prepares nothing until merges pause long enough for one run to pass. `pli_0acad109` tracks the main check's duration.
