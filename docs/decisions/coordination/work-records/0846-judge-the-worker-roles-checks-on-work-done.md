# ADR-0846: Judge the worker role's checks on work done

Status: `proposed`
Decision date: 2026-12-19
Related: [ADR-0209](../../execution/orchestration/0209-versioned-repository-role-contracts.md), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [work commands](../../../specifications/knowledge/work-records/commands.md#role-checks), `pli_1ad10a0d`

## Context

A role contract lists evaluation checks, each with a category such as `artifact_schema` or `project_verification`. Nothing read them when work ended. `lervo work done` closed a result, and a reviewer's verdict closed a review, without saying whether the worker's role checks held. The categories also had no place for the two things that show code work is right: the tests of its commit and a run of the installed product.

## Decision

1. Two categories join the role evaluation categories: `tests` (the CI check runs of the work's commit) and `installed_app` (a run of the installed product whose build holds the work's commit).
2. Each category has at most one reader. `judgeRoleChecks` in `@lervo/roles` judges a role's checks in the role's order with the reader of each check's category. A check is `passed`, `failed`, or `unknown`, and always carries a reason code and the evidence it was judged on:
   - a category with no reader is `unknown` with `role_check_unread`;
   - a reader that throws is `unknown` with `role_check_unreadable` and what it threw;
   - a `passed` or `failed` reading with no evidence is `unknown` with `role_check_without_evidence`.
3. The `tests` reader reads the check runs GitHub reports for the commit through `gh`, with a 5-second limit. It passes only when every run completed with `success`, `skipped`, or `neutral`. A completed run with `failure` or `timed_out` fails the check, with the failed runs as evidence. A run not completed, a commit with no runs, and any other conclusion are `unknown` (`ci_running`, `ci_none`, `ci_inconclusive`). Work with no commit is `unknown` with `role_check_no_commit`, and CI is not asked.
4. `installed_app` has no reader yet, so it is `unknown` with `role_check_unread` until installed runs are recorded as evidence. `project_verification` and the other categories are not read by `work done` either.
5. A `work done` that wrote a change judges the checks of the worker's role: for a result, the record's worker on the result's commit; for a verdict, the reviewed work's worker on the commit the verdict names, else the reviewed result's commit. A verdict on work the ledger does not hold is not judged. The role is read from the current role source. An agent the project does not know is `role_check_agent_unknown`, and a role that cannot be read is `role_check_role_unreadable`.
6. The judgment is said with the move, as text after the change and as `roleChecks` in the JSON answer. It is not written to the record: the role source and CI can be read again. A failed or unknown check does not refuse the move.
7. `core-engineer` and `ade-engineer` add a `tests` check and an `installed_app` check.

## Rejected alternatives

- **Refuse `work done` when a check fails.** A move would then wait on CI and on a reader that does not exist yet, and an `unknown` would block work that is right. Saying the judgment lets the reviewer and the owner act on it.
- **Store the judgment on the record.** It would freeze a reading that CI changes later, and the store would grow with every move.
- **Read `project_verification` on every `done`.** Running a suite inside a move takes minutes; the check stays `unknown` until a reader of recorded results exists.

## Consequences

- The role sources changed, so their contract hashes changed. An agent hired on the earlier hash gets a new assignment refused until `lervo upgrade --apply` refreshes its binding (ADR-0561). A release that carries this change must run the upgrade on every repository.
- A `done` that writes a change asks `gh` once, which adds about one second and at most five.

## Verification

- `role-check-judgment.test.ts`: `judges each check in the role's order by the reader of its category`, `keeps a failed check failed with what it failed on`, `says a reader that fails is unknown with how it failed, never passed`, `passes only when every run completed with success, skipped, or neutral`, `does not know while a run has not completed`, `does not know a commit with no runs`.
- `commit-check-runs.test.ts`: the `gh api` arguments, a refusal of anything but a full commit ID before `gh` runs, and `gh`'s own failure.
- `work-role-checks.test.ts`: who and which commit a result and a verdict are judged on, and nothing for a review of work not recorded; a `tests` check read from CI with `installed_app` left `unknown`; no commit; CI that cannot be read; an unknown agent and an unreadable role kept apart; the text; and that this repository's `core-engineer` and `ade-engineer` roles carry `tests` and `installed_app` checks.
- `work-owner-delegate.test.ts`: a `done` on a result the owner holds prints the role checks after the change.

## Follow-up

- Record installed product runs as evidence bound to the installed version and revision, and give `installed_app` its reader.
- Measure the p95 latency `gh` adds to `lervo work done` in the installed CLI against the 1-second command target.
