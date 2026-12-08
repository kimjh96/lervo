# ADR-0800: Verify the ADE inside the required check

Status: `proposed`
Decision date: 2026-12-09
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decision 1; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md); [ADE convention](../../../../foundation/ade-convention.md), "Repository gates"
Related: [ADR-0613](../../../execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md), [ADR-0615](../../../release/packaging/0615-version-the-ade-apart-from-the-cli.md), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), [ADR-0743](../../../knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md), `pli_d6cd11979f4ae8f590f512f1`

## Context

The ADE's checks ran in `ade.yml`, a workflow of their own that started only for changes under the ADE's paths. `main` requires one check, `CI verification (lervo-ci-v1)`, which Code quality publishes, so no ADE job could block a merge. ADR-0786's holds rerun only Code quality, so they could not verify the ADE again either.

- **What happened.** On 2026-12-08 the last ADE run of #1421, 48080148346, started at 14:19:59Z on head `db3d7abf0` over base `456c4046b`, and passed. At 14:20:25Z #1464 merged as `e7723f730`, changing 23 files, among them `apps/ade/scripts/check-*.mjs` and the motion specification. At 14:26Z #1541 merged as `4e15bb3e3`, changing 13 files, among them `apps/ade/scripts/check-layout.mjs`. #1421 merged unchanged at 15:00:15Z as `179b146bb`, and `main`'s ADE run 48088169946 failed its "ADE layout" job. ADR-0786, which would have held #1421 for its shared paths, merged at 15:06Z, after it.
- **Why ADR-0786 alone would not have caught it.** Its hold reruns Code quality, which did not run the ADE jobs, so the rerun would have passed. A change to the ADE's checks also need not touch a file the pull request changed: the checks read every ADE source.
- **What the main guard saw.** Nothing. The guard and release admission read Code quality runs, so a red ADE on `main` neither marked `main` red nor held a release.

## Decision

1. **The ADE jobs move into Code quality.** `ade.yml` is removed. Its jobs become `ade` ("ADE checks": the ADE release files, `pnpm ade:check`, and the catalog check) and `ade-browser` ("ADE layout" with the accessibility pass, and "ADE motion", in Linux WebKit) in `code-quality.yml`. Each needs the plan and, right after its checkout, aligns to the plan's `revision` like every other job, so a hold's rerun verifies the ADE on the `main` it holds for. The verification job needs both.
2. **The plan decides whether the ADE is verified.** `scripts/quality/lib/ci-ade-scope.mjs` publishes the plan's `ade` output. It is `true` for a dispatched or scheduled run, for paths that cannot be read, and for a change to an ADE input, to `code-quality.yml`, or to a repository root file other than Markdown, such as the lockfile, which the ADE build reads too. ADE inputs are `apps/ade/`, `.changes/ade/`, `packages/session-host-contract/`, `packages/design-tokens/`, `packages/ui/`, `packages/catalog/`, and the ADE release checker with the release modules it imports. The pre-push check reads the same checker pattern.
3. **The aggregate requires the ADE verdict the plan asked for.** `aggregateCiVerification` fails unless both ADE jobs `success` when the plan's `ade` is `true` and are `skipped` when it is `false`. A run of the current definition whose plan has no such output fails, because no verdict can be checked against it. A run that started on the definition before this decision has neither ADE job nor the output, and GitHub reruns it on that definition; `adeVerdictInputs` judges it by its plan's test units instead. When the plan selected every test, an ADE unit (`apps/ade` or one of the four packages above), or units it cannot read, the run fails with an error that asks for a push, since it cannot verify the ADE. Otherwise its change does not reach the ADE build, and the ADE jobs count as skipped.
4. **A push that changes the ADE holds the ADE pull requests.** ADR-0786's `hold` gains a reason, `ade_input`: when a push changed an ADE input, each open pull request that changed one too and shares no changed path with the push is held, and its rerun runs the ADE jobs on the new `main`. Its summary says both changed the ADE, whose checks read all of it.

## Consequences

- **An ADE failure blocks the merge.** "ADE checks", "ADE layout", and "ADE motion" now decide the required check, so their results are no longer only evidence that the review checklist asks for (A13).
- **`main`'s ADE failure is a red `main`.** The main guard and release admission read the same run, so a CLI release waits for a green ADE on `main` as well.
- **Runs cost about the same for ADE pull requests.** They ran the same three jobs before. A change to a root input or to `code-quality.yml`, a dispatched run, and the daily run now add them, and a hold for `ade_input` adds one rerun per ADE pull request open when `main` changes the ADE.
- **A dependency outside the ADE inputs is not covered.** A change to `packages/core` that breaks the ADE build passes here and fails on `main`, as it did under `ade.yml`. Covering it needs the ADE's dependency closure in the plan.
- **Owner rules that name the old job need their point renamed.** The Lervo store lists `.github/workflows/ade.yml#check` as the `ci` enforcement point of `rule_63422dba20862ac6ceb883ae` and `rule_8180771a54e835cb613c5e2e` (ADR-0743). It becomes `.github/workflows/code-quality.yml#ade`, which, unlike the old job, does fail the merge.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` replays #1421 against the pushes that merged #1464 and #1541. `fixtures/main-moved-1421-ade.json` holds #1421's head and 30 files, and each push's `before`, `after`, and changed paths, read with `git diff --name-only <merge>^1 <merge>`. `hold` holds #1421 on each push for `same_path`, and for `ade_input` when only the ADE check scripts changed; its rerun asks for the ADE jobs, and a failed "ADE layout" fails the aggregate, so the hold settles as `failure`. A pull request outside the ADE is not held.
- `scripts/quality/test/ci-verification-plan.test.mjs` covers the plan's `ade` output for each input, and the aggregate for missing, failed, skipped, and unexpected ADE results. It also covers runs of the earlier definition: documentation and core units pass, and ADE units, a full selection, and unreadable units fail.
- `scripts/quality/test/code-quality-workflow.test.mjs` checks that `ade.yml` is gone, that both ADE jobs need the plan, run on its `ade` output, and align to its revision first, and that the verification job needs them.
- Each of six reverted parts fails a test: the `ade_input` branch, the aggregate's ADE check, the verification job's need of `ade-browser`, and, in `adeVerdictInputs`, the ADE unit match, the detection of the current definition by its ADE jobs, and the failure for unreadable units.

## Rollout

The change takes effect for each pull request's next Code quality run after it merges. Merging it changes `code-quality.yml`, a shared input, so ADR-0786 holds every open pull request, and each rerun runs on the definition its run started with. The verification job aligns to the plan's revision and runs the current `ci-result.mjs`, which judges such a run by its test units (decision 3). A pull request whose change does not reach the ADE settles as before. A pull request that reaches the ADE fails until its next push, which runs the ADE jobs. One gap remains for those reruns: a change only to `.changes/ade/` or to the ADE release checker is in no ADE unit, so it settles without an ADE verdict once; its next push or `main`'s run checks it.
