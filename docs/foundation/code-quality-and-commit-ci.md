# Code quality and commit CI execution

## Current source contract

[ADR-0496](../decisions/operations/services/0496-share-exact-ci-builds-and-separate-release-generation-from-verification.md) amends the CI portion of [ADR-0470](../decisions/operations/services/0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md). The checked-in `.github/workflows/code-quality.yml` configures PRs, main pushes, explicit dispatch, and a daily full audit. Configuration establishes required behavior; hosted execution and savings require separate run receipts.

Every ordinary change retains frozen dependency installation, quality, commit, architecture, documentation, branding, natural-language, and base-bound release-completion checks. Only a completely observed diff of Markdown under `docs/`, excluding test and fixture directories, admits the documentation-only path. Unknown paths, missing ancestry, excessive input, packaged documentation, scripts, configuration, and release metadata select full coverage. Rename detection is disabled so both changed sides are classified. Explicit dispatch and daily audit always select full coverage.

## The pre-push check on the host

Before a branch reaches CI, Lervo's `pre-push` hook runs the tracked `.lervo/hooks/pre-push` in a checkout that set `lervo.repositoryHooks` to `true`. That file runs `scripts/quality/pre-push-check.mjs` ([ADR-0704](../decisions/operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md)). It compares each pushed branch with its merge base with the freshly fetched `main`. It then runs the checks of the "ESLint and Prettier" job, limiting ESLint and Prettier to the changed files and skipping types for a Markdown-only change. It refuses a worktree that is not exactly the pushed commit. Each run's outcome, codes, and times are kept in `lervo/pre-push-checks.jsonl` under the worktree's Git directory. Run by hand, `node scripts/quality/pre-push-check.mjs` checks the checked-out branch. Never push with `--no-verify`. The check runs no tests and no build, so CI still decides.

## Shared build and full verification

All jobs use Node 22.13.0 on Ubuntu. Full coverage adds source typechecking and one artifact producer running `pnpm build`, manifest verification, and SBOM verification. The producer shares only workspace `dist` directories through a run-local archive retained for three days.

Four test shards restore the exact build after validating revision, workflow/run identity, Node version, OS, architecture, digest, allowed paths, regular-file types, and destination parents. Failed-consumer retries may reuse a successful producer from an earlier attempt of the same run; future-attempt or different-run artifacts are rejected. A rerun producer replaces its same-run artifact. Restore removes stale output files only after validation. macOS and Windows release checks build independently.

Tests retain two workers, the 30-second default deadline, a 45-minute shard timeout, and per-process temporary user-state and user capability-root isolation. The bounded timing profile and CI-specific sequencer change placement and start order only. `scripts/quality/refresh-test-durations.mjs --from-ci` rewrites the profile from the median test plus collection time in the shard ledgers of the newest five full runs; it can still read one run's `gh run view --log` output. Every discovered file is assigned exactly once; new files are included. Test assertions, pool, and isolation remain intact.

Each shard records a test input ledger ([ADR-0565](../decisions/operations/services/0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md)). After the shards, the `Test reuse shadow` job predicts which files earlier trusted runs could have replaced and compares that with this run's results. It publishes the run's input index for seven days and its shadow report for 30 days. No job needs it, and it never fails the run or changes which tests run. Its comparison step stops at its own deadline, shorter than the job's, so a slow comparison cannot cancel the run and block release preparation.

Distribution checks use the same build on explicit dispatch, daily audit, and full main pushes and pull requests without pending release intent. They cover unsigned attestation, built CLI/Hub/Node, standalone distributions, packed CLI, isolated registry publication fixtures, and knowledge lint. Prepared feature pull requests and fallback release candidates receive these checks through their explicit dispatch. A `pull_request` run whose merge commit adds a pending intent runs its build and tests like any other ([ADR-0690](../decisions/release/packaging/0690-run-full-tests-on-pull-requests-that-carry-release-intent.md), which superseded ADR-0592's `release_pending` coverage), because batched releases merge such pull requests unprepared.

## Source test package resolution

Local Vitest and the CI config share the root `vitest.config.ts` aliases. Source tests resolve workspace library imports to authored `src` entrypoints. A package's default `dist` export must not silently select stale JavaScript. Specific subpath aliases precede their root alias; the currently imported subpath is `@lervo/repository-knowledge/workstream`.

`pnpm repository-scripts:check`, included in `pnpm quality:check`, runs `scripts/quality/check-test-source-aliases.mjs`. This static check reads workspace manifests, the literal alias object, and tracked or untracked test files and helpers under `apps`, `packages`, and `scripts`. It parses imports, re-exports, type imports, literal dynamic imports, `require`, and Vitest mock imports without evaluating tests or importing the Vitest config. It rejects missing aliases, missing targets, aliases outside the owning package's source, and root aliases that shadow a used subpath. Nonliteral computed imports and imports inside subprocess code strings remain outside this static claim.

The phase-zero audit found 104 workspace packages and 17 missing root aliases. All 15 library packages below export only `.` through `dist/index.js`, have `src/index.ts`, and define no private `#` imports. Each now has a source alias. [ADR-0560](../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) later removed `assignment-connector-conformance`, `execution-reliability`, `identity-migration`, `organization-credential-source-file`, `organization-deployment-contract`, `organization-deployment-sqlite`, and `product-surface-projection`, so the table lists the remaining 8. The two distribution-only packages remain exact-name exceptions with reasons in `scripts/quality/lib/test-source-aliases.mjs`.

| Package under `@lervo/`              | Resolution and reason                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| `agent-organization`                 | Source; organization and deliberation contracts.                             |
| `application-contract`               | Source; shared application types and runtime contracts.                      |
| `conversation-deliberation-contract` | Source; deliberation identity and state contracts.                           |
| `filesystem-durability`              | Source; synchronization behavior and optional native fallback.               |
| `hub-runtime`                        | Source; importable runtime API. Launcher subprocesses retain built binaries. |
| `node-work-admission`                | Source; admission storage API.                                               |
| `request-grounding`                  | Source; request grounding contracts.                                         |
| `cli`                                | Built executable or packed files; no library export or source index.         |
| `node-runtime-dependencies`          | Distribution dependency manifest; no source or runtime export.               |

Built-artifact tests retain explicit `dist` paths, packed-consumer resolution, and subprocess launchers. Vitest aliases do not apply inside those subprocesses or external bundlers. Native distribution tests retain built modules and native artifacts; source tests can exercise the optional native fallback. Schema source imports retain `#compiled-validators` and `#coordinate-data-validation` package imports. The existing global setup verifies or generates validators as required by [ADR-0503](../decisions/execution/verification/0503-compile-schema-validators-at-build-time.md).

This closes an alias omission within the existing source-test setup. It does not amend ADR-0496's exact shared-build transfer or ADR-0503's generated-validator boundary. Static success proves alias coverage for observed literal imports; it does not prove test assertions or built artifacts passed.

## Source test module loading

Every test file runs in its own isolated process, so each one loads its whole module graph again. Before this change, collection took about 40% of all test worker time. Two settings in the root `vitest.config.ts` cut that repeated work. They do not change test selection, assertions, pool, isolation, or product sources.

- **Generated validators load natively.** `server.deps.external` matches `packages/schemas/dist/generated/*.js`. These files are the self-contained ES modules from ADR-0503, about 6 MB each. When vite-node inlines one, it rewrites it, and every process then compiles that copy inside a single wrapper function. That made it the most expensive module in most test files. Node now loads the same bytes, so the module instance and its exports stay the same.
- **One compile cache per run.** The `test-compile-cache-directory.mjs` global setup creates a temporary directory and removes it at teardown. The `test-compile-cache.mjs` setup file enables Node's compile cache in each worker and flushes it after the file's hooks. Workers are usually killed rather than exiting, so without that flush Node would never write the cache. V8 rejects any entry whose source or flags differ, and child processes do not inherit the cache.

The toolchain digest of ADR-0565 includes the `scripts/quality/lib/test-*.mjs` setup modules that the configuration loads, so changing them invalidates every recorded closure. The [roadmap](../roadmap/operations/ci-cost-and-duration.md#test-module-loading-2026-11-15) records the measurements.

## Local test workers

Vitest's `forks` pool ends its workers with a signal. A run that is killed, or whose terminal closes, sends none, so its workers kept running with their tests, timers, and memory. On 2026-12-02 nine of them held about 36 GB of a 24 GB Mac. Two settings in the root `vitest.config.ts` prevent this; neither changes CI, test selection, assertions, pool, or isolation. The setup file is one of the `test-*.mjs` modules in the toolchain digest, so the first CI run after it changed reran every test once instead of reusing recorded results.

- **A worker without its run exits.** The `test-worker-orphan-exit.mjs` setup file ends a forked worker when its IPC channel closes or another process adopts it. A worker with no IPC channel is left alone.
- **Local runs use at most four workers.** Outside CI, `maxWorkers` is half the cores, from one to four. CI sets `CI=true` and passes its own two workers, so its runs are unchanged.
- **Tests run as no agent.** An agent's session sets `LERVO_AGENT_ID`, `LERVO_CONVERSATION_ID`, and `LERVO_SESSION_LABEL`. The `test-user-state-isolation.mjs` setup file removes all three, because a test's own repository does not know that agent. Two tests failed only inside agents' sessions, never in CI. A test that needs an identity sets its own.
- **Tests never use the host's real Lervo state.** An agent's session also sets `LERVO_USER_STATE_DIRECTORY` and `LERVO_USER_CAPABILITY_ROOT` to the host's real folders. The setup file therefore always points both at private folders it made itself, and never keeps a value from the environment. One folder is made per test process and kept across that process's test files. On 2026-12-03 a test run from a session registered two temporary repositories in the owner's registry. After that, every repository upgrade and follower pass failed on them (`pli_2184372e`).

## The merge a pull request run verifies

GitHub fixes a pull request run's `github.sha`, its `refs/pull/N/merge` commit, when the event fires, and that commit can still sit on a base from before the newest merges. On 2026-12-02 runs started five minutes after #930 merged tested a `main` without it and failed on the test #930 had fixed, so each pull request needed one more full run.

- **The plan job verifies today's base.** `scripts/quality/ci-current-merge.mjs plan` fetches the base branch tip. GitHub's merge commit stays when its first parent is that tip; otherwise the head is merged into the tip again. The plan publishes that `revision` and the `testedBase`.
- **Every later job tests the same commit.** Right after its checkout, each job that checked out GitHub's other commit runs `ci-current-merge.mjs align`. It rebuilds the merge with the same parents, message, author, committer, and times, and fails unless the result is exactly the plan's revision.
- **A base change runs it again.** GitHub sends a retargeted pull request, such as a stacked one whose parent merged, only an `edited` event, which Code quality does not take, and a run started by reopening could still carry GitHub's merge commit and workflow file from the old base. `code-quality-base-change.yml` takes `edited` only when the base changed and calls Code quality as a reusable workflow with the pull request's event, so the plan merges the head into the new base as it is then. A push afterwards supersedes it through Code quality's pull request concurrency group. A title or body edit starts no verification and takes a concurrency group of its own, because concurrency applies before the job's condition: sharing the group would cancel the running Code quality on every edit. Its runs belong to that workflow, so reuse never takes them as earlier evidence.
- **A conflict fails the plan visibly** with `ci_current_merge_conflict`. The pull request then needs the base merged into it, as GitHub's mergeability check would also show.
- **The scope is the pull request's own change on that base.** `ci-plan.mjs` diffs the merge against its first parent, the tested base, not the event's recorded base. Commit lint and the pull request release completion check read the same base from the plan. A recorded base from before newer merges would widen the scope with everything merged since, and release completion could then demand intent for a path the pull request never touched.
- **A merge that never starts keeps its own error.** When `git merge` fails before leaving anything to abort, such as for an unreadable commit, the plan fails with `ci_current_merge_failed` and git's message instead of the abort's.

## Aggregate, events, and release effects

`CI verification (lervo-ci-v1)` always evaluates the required job results. Its versioned receipt distinguishes `full` and `documentation_only`; failed, cancelled, skipped-required, and unknown results cannot become success. Hosted required-check configuration must be reconciled with this aggregate during rollout; local source checks do not establish that branch protection was changed.

Explicit candidate dispatch binds both the expected candidate SHA and its source base. A moved branch fails planning. Same-repository `lervo/release-cli` PR events delegate to this dispatch to avoid duplicate heavy verification. A fork with the same branch name retains ordinary PR verification. When such a dispatch passes on a `chore(cli): prepare release` commit, its `release-matrix` job starts the CLI release matrix for that commit ([ADR-0593](../decisions/release/packaging/0593-start-the-release-matrix-after-verification-and-prepare-on-linux.md)), so a commit that fails never runs the macOS and Windows legs.

Read-only verification cancels superseded pull request and dispatched runs by workflow and ref. A push to `main` takes a group of its own commit in Code quality, Commit convention, and ADE, and is never cancelled, so every commit on `main` keeps a check that release preparation can admit ([ADR-0712](../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)). The daily scheduled run uses its own group too. Release generation and tag effects remain serialized and non-cancellable. [Release preparation evidence](../distribution/release-preparation-workflow-evidence.md) defines their gates. The separate commit workflow remains unchanged; code quality also validates its exact introduced range. No last-commit fallback in the separate workflow proves validation of an unavailable full range.

## Node compatibility and evidence

Root `engines.node`, workflow Node versions, and the tilde `@types/node` range stay aligned with the supported minimum. The alignment regression test remains required. Raising the minimum requires reviewed release intent under [CLI version management](../distribution/cli-version-management.md).

See the [implementation evidence](../evidence/quality/ci-cost-and-duration-implementation.md) for local results and the [roadmap](../roadmap/operations/ci-cost-and-duration.md) for hosted acceptance. Historical narrative without matching workflow bytes or execution receipts is not operational evidence. This reference does not establish a hosted pass, publication, or observed bill reduction.
