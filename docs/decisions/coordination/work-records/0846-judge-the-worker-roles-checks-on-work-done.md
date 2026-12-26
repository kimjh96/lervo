# ADR-0846: Judge the worker role's checks on work done

Status: `accepted`
Decision date: 2026-12-19
Amended by: [ADR-0851](0851-record-installed-cli-runs-as-evidence-for-work.md) (`installed_app` is read from recorded installed CLI runs), [ADR-0859](0859-record-test-runs-bound-to-the-works-commit-as-evidence.md) (`tests` is read from recorded test runs of the work's commit)
Amended by: [ADR-0848](../conversations/agent-organization/0848-fail-only-the-role-a-role-file-cannot-resolve.md)
Related: [ADR-0700](0700-call-agents-only-when-work-changes.md), [ADR-0209](../../execution/orchestration/0209-versioned-repository-role-contracts.md), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [role checks](../../../specifications/knowledge/work-records/role-checks.md), `pli_1ad10a0d`

## Context

A role contract lists evaluation checks, each with a category such as `artifact_schema` or `project_verification`. Nothing read them when work ended. `lervo work done` closed a result, and a reviewer's verdict closed a review, without saying whether the worker's role checks held. The categories also had no place for the two things that show code work is right: the tests of its commit and a run of the installed product.

## Decision

1. Two categories join the role evaluation categories: `tests` (a run of the tests the work's change affects, bound to the work's commit) and `installed_app` (a run of the installed product whose build holds the work's commit).
2. Each category has at most one reader. `judgeRoleChecks` in `@lervo/roles` judges a role's checks in the role's order with the reader of each check's category. A check is `passed`, `failed`, or `unknown`, and always carries a reason code and the evidence it was judged on:
   - a category with no reader is `unknown` with `role_check_unread`;
   - a reader that throws is `unknown` with `role_check_unreadable` and what it threw;
   - a `passed` or `failed` reading with no evidence is `unknown` with `role_check_without_evidence`.
3. No category has a reader yet. `tests` and `installed_app` are `unknown` with `role_check_unread` until test runs and installed runs are recorded as evidence bound to a commit. `project_verification` and the other categories are not read by `work done` either.
4. A `work done` that wrote a change judges the checks of the worker's role:
   - for a result, the record's worker on the result's commit;
   - for a verdict, the reviewed work's worker on the commit the verdict names, else the reviewed result's commit;
   - a verdict on work the ledger does not hold is not judged.

   The role is read from the current role source. An agent the project does not know is `role_check_agent_unknown`, and a role that cannot be read is `role_check_role_unreadable`.

5. The judgment is said with the move, as text after the change and as `roleChecks` in the JSON answer. It is not written to the record: the role source and the evidence can be read again. A failed or unknown check does not refuse the move.
6. No role source names the new categories in the release that adds them. A release that does not know a category refuses the whole role source with `evaluation_bundle_invalid`, and one unreadable role fails the team listing, so a role source names `tests` or `installed_app` only after a release that reads them is installed on every repository.

## Rejected alternatives

- **Read the commit's CI check runs from GitHub through `gh`.** Work records, turns, and memory do not call a forge (ADR-0700); a move would wait on GitHub and judge by what a forge reports rather than what Lervo recorded. `tests` waits for a reader of recorded runs instead.
- **Refuse `work done` when a check fails.** A move would then wait on a reader that does not exist yet, and an `unknown` would block work that is right. Saying the judgment lets the reviewer and the owner act on it.
- **Store the judgment on the record.** It would freeze a reading that later evidence changes, and the store would grow with every move.
- **Read `project_verification` on every `done`.** Running a suite inside a move takes minutes; the check stays `unknown` until a reader of recorded results exists.

## Consequences

- No role source changes here, so no contract hash changes and no upgrade is needed to refresh bindings. Until a role names `tests` or `installed_app`, `work done` says the checks the roles already have, each `unknown` as unread.
- A `done` that writes a change reads the worker's role source once; it asks no other system.

## Verification

- `role-check-judgment.test.ts`: `judges each check in the role's order by the reader of its category`, `keeps a failed check failed with what it failed on`, `says a reader that fails is unknown with how it failed, never passed`, and a reading with no evidence kept `unknown`.
- `work-role-checks.test.ts`: who and which commit a result and a verdict are judged on, and nothing for a review of work not recorded; every check `unknown` as unread; an unknown agent and an unreadable role kept apart; and the text.
- `no-forge.test.ts`: nothing in work or memory reaches GitHub.
- `work-owner-delegate.test.ts`: a `done` on a result the owner holds prints the role checks after the change.

## Follow-up

- After a release that reads `tests` and `installed_app` is installed on every repository, add a check of each to `core-engineer` and `ade-engineer`, and run `lervo upgrade --apply` for the new role hashes.
- Record test runs as evidence bound to a commit, and give `tests` its reader: done in ADR-0859.
- Record installed product runs as evidence bound to the installed version and revision, and give `installed_app` its reader: done for the CLI in ADR-0851.
