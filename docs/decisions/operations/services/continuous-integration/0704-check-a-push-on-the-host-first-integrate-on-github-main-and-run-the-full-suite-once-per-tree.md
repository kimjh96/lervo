# ADR-0704: Check a push on the host first, integrate on GitHub main, and run the full suite once per tree

Status: `accepted`
Decision date: 2026-12-03
Amended by: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (step 4), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md) (step 3), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (step 3), [ADR-0999](0999-give-each-decision-number-to-one-record-before-a-push.md) (step 1)
Amends: [ADR-0687](../../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (Lervo's Git hooks run the repository's own hook), [ADR-0610](../../../knowledge/maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md) (Lervo keeps local `main` at `origin/main` plus its unpublished commits)
Related: [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), owner rule `rule_0336b0ee4538fd7f38960406`

## Context

The owner named CI/CD as the team's bottleneck on 2026-12-03. Three causes stood out that day.

1. **Pushes fail in CI on checks a host runs in seconds.** A Code quality run takes about 20 minutes, and its fast job fails on a commit header, a format list, a type error, or a document's size. Every failed Code quality and Commit convention run on six pull requests, read from their logs:

   | Pull request | What failed                                                           | Fails the same on the host? |
   | ------------ | --------------------------------------------------------------------- | --------------------------- |
   | #989         | commit header of 114 characters (`pnpm commit:lint`)                  | yes                         |
   | #996         | an edited file still on the Prettier frozen list (`quality:check`)    | yes                         |
   | #996         | a build error from #989, merged to `main` meanwhile                   | no, only on the merge       |
   | #996         | two real test failures, and two tests that `main` itself broke        | no, tests are not fast      |
   | #997         | a type error in a test (`pnpm typecheck`)                             | yes                         |
   | #997         | the same two tests that `main` broke                                  | no, only on the merge       |
   | #1014        | an ADR of 16,547 bytes over the 16,384-byte bound (`pnpm docs:check`) | yes                         |
   | #1017        | an edited file still on the Prettier frozen list (`quality:check`)    | yes                         |
   | #1024        | GitHub had no macOS runner for the job                                | no, not the code            |

   A host check would have caught every failure of #989, #1014, and #1017, and the first failure of #996 and #997. It cannot catch test failures, a `main` that moved under the branch, or a missing runner.

2. **Two mains drift.** The team lands on GitHub `main` by pull request. Lervo's background effects commit onto each checkout's local `main` (ADR-0610) and republish them by pull request (#992, open six hours). The owner's checkout is two Lervo commits ahead of `origin/main` and 1,008 behind it. New worktrees replay those unpublished commits into feature branches (`workspace-start-effects.ts`).

3. **The full suite runs again on the same change.** For the v0.81.1 cycle, the main push after #1012 merged ran all four test shards again for 21.7 minutes. It was tested on a `main` from before #1011 landed, so the merged tree had no receipt. Release preparation also prepared the candidate again after three main pushes, 9 to 11 minutes each. The release pull request and its merge reused the tests.

## Decision

### 1. A pre-push check on the host

- **Where it runs.** Lervo owns the checkout's `pre-push` hook file (ADR-0687), and a hook of the user's there turns Lervo's gate off (`rule_9e8793dd03de606e27251917`). Lervo's hook therefore runs the repository's own `.lervo/hooks/<hook>`, a tracked file, once the knowledge gate lets the action run, fails open, or is missing. It passes Git's arguments and pushed refs, and the repository hook's status decides. A gate that holds the action stops it first. A repository hook that is there but is no executable file refuses the action and names it. This is Lervo behavior, released as a `minor` CLI change.
- **Who chooses to run it.** Git never clones hooks, so checking out a branch, such as someone else's pull request, never runs its code. Lervo keeps that: it runs the repository hook only in a checkout whose Git config sets `lervo.repositoryHooks` to `true`. The value lives in the repository's common config, so every worktree shares it and nothing is installed per worktree. Without it, hook v2 behaves as v1. For lervo, step 1 sets it on the owner's Mac and reports the undo, `git config --unset lervo.repositoryHooks`.
- **What it checks.** lervo's `.lervo/hooks/pre-push` runs `scripts/quality/pre-push-check.mjs`. For each pushed branch, it fetches the default branch and compares the push with its merge base with it, as a pull request is compared. A push to `main` itself is compared with the remote commit it replaces. It runs the checks of CI's "ESLint and Prettier" job, three at a time, and reports every failure in one push:

  | Check                                             | Scope                                                                                                          |
  | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `commitlint --from <base> --to <head>`            | the branch's commits                                                                                           |
  | ESLint                                            | changed source files; whole when `package.json`, the lockfile, a `tsconfig`, or ESLint's config changes        |
  | `run-prettier.mjs --check --base <base>`          | changed files and the paths the frozen list stopped listing; whole when the format's config or version changes |
  | code convention, repository scripts, architecture | whole repository (each under 5 s)                                                                              |
  | `pnpm typecheck`                                  | whole project, skipped when only Markdown changed                                                              |
  | docs, brand, natural-language evaluation          | whole repository (each under 1 s)                                                                              |
  | `release:completion:check --base <base>`          | the branch's change                                                                                            |

- **Measured time.** On the owner's Mac on 2026-12-03, for this branch's 24 paths, the whole check takes 5 to 11 s with a warm TypeScript build cache. In a fresh worktree right after `pnpm install`, as every agent task starts, it took 23.4 s, 19.0 s of it typecheck (Bora's run). A change to `package.json` or the lockfile runs Prettier and ESLint whole, about 85 s. The aim was 1 to 2 minutes.
- **What it refuses.** The checks read the worktree's files, so the worktree must be the pushed commit. The check refuses a pushed branch that is not the checked-out commit, and a worktree with any modified, staged, or untracked file, which it lists. It also refuses a branch with no installed dependencies, or no history shared with the default branch. Each refusal names its reason (`rule_71ba2fb394f82b0827829cd2`). A tag push carries no commits to check and passes with a line saying so.
- **Its record.** Each run appends one JSON line to `lervo/pre-push-checks.jsonl` under the worktree's Git directory, which is not repository content. The file keeps the newest 200 runs. Required fields:
  - `schemaVersion` (1), `at`, `outcome` (`passed`, `failed`, or `refused`), and `durationMs`.
  - `refs`: each pushed branch's remote ref, local commit, and base.
  - `checks`: each check's id, outcome, and duration.
  - `baseFetched`: false when the default branch could not be fetched, so the base came from the last fetch. The run says so.
  - `code`, only on `failed` and `refused`: `checks_failed`, `dependencies_missing`, `not_checked_out`, `worktree_differs` (with `count`, the number of differing paths), `no_shared_history`, or `unexpected_error`.

  The record holds commit ids, ref names, check ids, codes, counts, and times. It never holds file contents, paths, or command and Git output; those are only shown. A record that cannot be written is reported, and the push outcome stands. A `failed` or `refused` push did not leave the host.

- **No skipping.** Agents never push with `--no-verify` (AGENTS.md). Until a release with hook v2 reaches the host, AGENTS.md has agents run `node scripts/quality/pre-push-check.mjs` before each push. Git does not run any hook for such a push, so the hook cannot record one. Where `lervo.repositoryHooks` is `true`, the provider hook refuses it and records the attempt (delivery spec). That is rollout step 2.
- **Lervo's own pushes** skip hooks: publication already did, and the store migration push now does, since its temporary worktree has no installed dependencies.

### 2. One integration main: GitHub `main`

GitHub `main` is the integration point: pull requests, CI receipts, release preparation, and tags read it. A checkout's local `main` becomes a copy of it that Lervo keeps current, not a second line of history.

- **Effects the checkout needs now still commit on local `main`.** ADR-0610's effects (the terminal hook launcher, the Lervo block of `AGENTS.md`, instruction bridges, and generated owner rules) must work before any pull request merges, and leaving them uncommitted is the failure ADR-0610 fixed. Lervo commits them on local `main` as it does today and publishes them by pull request.
- **Lervo keeps local `main` at `origin/main` plus its own unpublished commits.** Each publication cycle moves it from the last fetch, and again after a merge (ADR-0610). It fast-forwards, or replays Lervo's unpublished commits onto `origin/main` and moves by `reset --keep`; it never merges. While a publication pull request is open, `main` keeps that pull request's commits, as a recorded hold. A rewrite is reported with its undo. A local `main` with a commit that is neither Lervo's nor on `origin/main` is left as it is and raised as attention, and Lervo commits no effect there until it is resolved.
- **New worktrees start from `origin/main`** and stop replaying unpublished Lervo commits into feature branches. Lervo's own publication pull request carries them.
- **No remote, no network, or no credentials.** Where there is no remote default branch, ADR-0610's checked-out base applies, and local `main` is the only main. When a fetch or publication fails, effects keep committing on local `main`, the publication waits, and a notice names what is missing (invariants 1 and 10).
- **The owner's checkout today.** It holds two Lervo commits, `ebc6b48a6` and `a0f452403`, the second published by #992. Step 3 publishes whatever of their bytes `origin/main` lacks, then runs `reset --keep` onto `origin/main` once, and reports the old tip as the undo.

Local `main` as the integration point was rejected: CI, release preparation, and tags would each have to read a ref GitHub never sees. ADR-0687's end state removes the publication pull request once every repository reads knowledge from the store.

### 3. The full suite once per tree

- **Merge only a verified branch.** Branch protection on `main` requires the `CI verification (lervo-ci-v1)` check with `enforce_admins: true`, since everyone here acts as the repository admin.
- **An up-to-date branch.** Once a head contains `main`, the tree `ci-current-merge.mjs` tested is the one that lands, so the main push reuses it by tree and a moved `main` cannot bring broken tests in, as `3f30f854` did to #996 and #997. The price is one update and rerun for each pull request that `main` passed. ADR-0718 requires it from 2026-12-04, before step 4's measurement.
- **No merge queue.** GitHub offers merge queues only to organization-owned repositories, and `kimjh96/lervo` belongs to a personal account.
- **Every automated merge path is checked first.** Before the protection is turned on, step 4 confirms that the release pull request's dispatched status, the knowledge publication pull request's merge, and the release tag workflow each satisfy it. The change and its undo, deleting the protection with `gh api -X DELETE repos/kimjh96/lervo/branches/main/protection`, are reported after the fact.
- **Prepare the release candidate again only when its inputs change.** Release preparation refreshes the candidate when the pending intent set or the source it was prepared from changes in a way the candidate does not already hold. A main push that changes neither costs no new candidate.
- **Reuse the fast job on the release pull request.** When the candidate differs from a verified tree only in release metadata, the CLI version, and `.changes/`, it reuses quality by the tests digest (ADR-0565). It still runs the build, manifest, SBOM, release-metadata tests, and distribution checks.

### 4. CI results

Each agent watches its own pull request's checks in the background and ends its turn meanwhile (`rule_0336b0ee4538fd7f38960406`). No other mechanism is added.

## Consequences

- Header, format, type, documentation, and release-intent failures stop costing a 20-minute CI run. A push takes about 5 to 25 seconds longer, and about 85 seconds when `package.json` or the lockfile changes.
- A worktree with stray files cannot push until they are committed, removed, or ignored, since a file left out of a commit often passes on the host and fails in CI.
- The hook protects lervo only after the CLI release that carries hook v2 reaches the host and `lervo.repositoryHooks` is set. Hook v2 goes into the next batched release. Until then, agents run the check by hand.
- A pull request that `main` passed must be updated and verified again before it merges, in exchange for a `main` that never holds an untested tree.

## Limits

- The check does not run tests, the build, or distribution checks. It does not see a `main` that moves after its fetch.
- Git runs no hook for `--no-verify` or on a host without hook v2. Where no provider hook runs, nothing records such a push.

## Verification

- `apps/cli/test/knowledge-git-hooks.test.ts`, under real `git commit` and `git push`: the repository hook decides when the gate allows, is missing, or fails. It never runs when the gate holds, or without `lervo.repositoryHooks`. A non-executable one refuses with its path, and the pre-push hook receives Git's arguments and pushed refs.
- `scripts/quality/test/pre-push-plan.test.mjs`: deletions are left out, an unreadable line is refused, each scope rule holds, and the ledger keeps the newest 200 runs.
- `scripts/quality/test/run-prettier-base.test.mjs`: the `--base` scope rules.
- `scripts/quality/test/pre-push-check.test.mjs`, as Git runs it: a tag push passes, and the check refuses missing dependencies, a dirty worktree, and a branch other than the checked-out one. The record keeps the refusal's code and count, not the paths.

## Rollout

1. This ADR, reviewed by Bora and accepted by the product owner on 2026-12-04, with the hook and the check (Sena). After the release that carries hook v2, Sena sets `lervo.repositoryHooks` on the owner's Mac and removes the interim AGENTS.md clause. Done on 2026-12-06 (pli_18e81c75).
2. The provider hook denies `git push --no-verify` from an agent's session and records `git_push_verify_skipped` (Noel, #1048).
3. One integration main: Lervo keeps local `main` at `origin/main` plus its unpublished commits, new worktrees start from `origin/main`, and the owner's checkout is reset once (Juno, who wrote the local-base migration).
4. Branch protection on `main` with `enforce_admins`, the up-to-date measurement, candidate refresh only on changed inputs, and quality reuse on the release pull request (Sena).
