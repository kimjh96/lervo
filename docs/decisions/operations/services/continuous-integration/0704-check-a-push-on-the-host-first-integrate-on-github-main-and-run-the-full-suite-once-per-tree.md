# ADR-0704: Check a push on the host first, integrate on GitHub main, and run the full suite once per tree

Status: `proposed`
Decision date: 2026-12-03
Amends: [ADR-0687](../../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (Lervo's Git hooks run the repository's own hook), [ADR-0610](../../../knowledge/maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md) (effects stop advancing a checkout's local `main`)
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

2. **Two mains drift.** The team lands on GitHub `main` by pull request. Lervo's background effects commit onto each checkout's local `main` (ADR-0610) and republish them by pull request (#992, open about six hours, six Code quality runs). The owner's checkout is two Lervo commits ahead of `origin/main` and 1,008 behind it, with a knowledge policy from before the store migration. New worktrees replay those unpublished commits into feature branches (`workspace-start-effects.ts`).

3. **The full suite runs again on the same change.** For the v0.81.1 cycle, the main push after #1012 merged ran all four test shards again for 21.7 minutes. #1012 was tested on a `main` from before #1011 landed, so the merged tree had no receipt to reuse. Release preparation also prepared the candidate again after each of three main pushes, at 9 to 11 minutes each. The release pull request and its merge reused the tests, so the cycle's repeats are the main push and the re-preparation.

## Decision

### 1. A pre-push check on the host

- **Where it runs.** Lervo owns the checkout's `pre-push` hook file (ADR-0687), and a hook of the user's there turns Lervo's gate off (`rule_9e8793dd03de606e27251917`). Lervo's hook therefore runs the repository's own `.lervo/hooks/<hook>`, a tracked file, once the knowledge gate lets the action run, fails open, or is missing. It passes Git's arguments and pushed refs, and the repository hook's status decides. A gate that holds the action stops it first. A repository hook that is there but is no executable file refuses the action and names it. Every worktree shares the hooks directory, and the file is in every checkout, so nothing is installed per worktree. This is Lervo behavior, released as a `minor` CLI change.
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

- **Measured time.** On this branch (21 paths, 2026-12-03, the owner's Mac), the whole check takes 5 to 11 s, cold lint cache included. Over the whole repository, Prettier takes 77 to 85 s and a cold ESLint 40 to 51 s. A change to `package.json` or the lockfile runs both whole, about 85 s. An early version that also ran them whole for a frozen-list edit took 85.5 s on this branch, so a frozen-list edit now checks only the paths it releases. The aim was 1 to 2 minutes.
- **What it refuses.** The checks read the worktree's files, so the worktree must be the pushed commit. The check refuses a pushed branch that is not the checked-out commit, and a worktree with any modified, staged, or untracked file, which it lists. It also refuses a branch with no installed dependencies, or no history shared with the default branch. Each refusal names its reason (`rule_71ba2fb394f82b0827829cd2`). A tag push carries no commits to check and passes with a line saying so. Run by hand with no input, the check treats the checked-out branch as pushed.
- **Its record.** Each run appends one JSON line to `lervo/pre-push-checks.jsonl` under the worktree's Git directory, which is not repository content. The file keeps the newest 200 runs. Required fields:
  - `schemaVersion` (1), `at`, `outcome` (`passed`, `failed`, or `refused`), and `durationMs`.
  - `refs`: each pushed branch's remote ref, local commit, and base.
  - `checks`: each check's id, outcome, and duration.
  - `reason`, only on `failed` and `refused`.

  The record holds commit ids, ref names, check ids, and times, never file contents or command output. A record that cannot be written is reported, and the push outcome stands. A `failed` or `refused` push did not leave the host.

- **No skipping.** Agents never push with `--no-verify` (AGENTS.md). Git does not run any hook for such a push, so the hook cannot record one. The provider hook that already reads an agent's `git push` (delivery spec) will deny `--no-verify` and record the attempt. That is rollout step 2.
- **Lervo's own pushes.** Lervo's publication push already skips hooks. The store migration push now skips them too, because its temporary worktree has no installed dependencies, and the pull request's CI checks its commit.

### 2. One integration main: GitHub `main`

GitHub `main` is the only integration point. Pull requests, CI receipts, release preparation, and tags already read it. Lervo stops advancing a checkout's local `main` by itself. It builds each effect's commit on `origin/main` in a temporary worktree, which the publication replay path already does, and publishes it by pull request. New worktrees start from `origin/main` and stop replaying unpublished Lervo commits. ADR-0687's end state removes the publication pull request once every repository reads knowledge from the store. This decision only stops the second main from forming before then. Local `main` as the integration point was rejected: CI, release preparation, and tags would each have to read a ref GitHub never sees.

### 3. The full suite once per tree

- **Merge through a queue.** A pull request merges through GitHub's merge queue. Code quality takes `merge_group`, and the queue tests the exact tree that lands on `main`. The main push then reuses the build, tests, and distribution checks by tree, as the release merge already does. A `main` that another merge moved can no longer bring broken tests in, as `3f30f854` did to #996 and #997. The queue's run is a full suite only when the tree has no receipt.
- **Prepare the release candidate again only when its inputs change.** Release preparation refreshes the candidate when the pending intent set or the source it was prepared from changes in a way the candidate does not already hold. A main push that changes neither costs no new candidate.
- **Reuse the fast job on the release pull request.** When the candidate differs from a verified tree only in release metadata, the CLI version, and `.changes/`, it reuses quality by the tests digest (ADR-0565). It still runs the build, manifest, SBOM, release-metadata tests, and distribution checks.

### 4. CI results

Each agent watches its own pull request's checks in the background and ends its turn meanwhile (`rule_0336b0ee4538fd7f38960406`). No other mechanism is added.

## Consequences

- Header, format, type, documentation, and release-intent failures stop costing a 20-minute CI run. A push takes 5 to 85 seconds longer.
- A worktree with stray files cannot push until they are committed, removed, or ignored. This is deliberate: a file left out of the commit is a common cause of a branch that passes on the host and fails in CI.
- The hook protects lervo only after the CLI release that carries Lervo's hook v2 reaches the host. Until then, agents run `node scripts/quality/pre-push-check.mjs` by hand before pushing.
- Effects reach the owner's checkout only through a pull. The merge queue adds a wait before `main` moves, in exchange for a `main` that never holds an untested tree.

## Limits

- The check does not run tests, the build, or distribution checks. It does not see a `main` that moves after its fetch.
- Git runs no hook for `--no-verify`, `git push` from a tool that skips hooks, or a host without Lervo's hook v2. Until step 2 lands, nothing records such a push.

## Verification

- `apps/cli/test/knowledge-git-hooks.test.ts`, under real `git commit` and `git push`:
  - the repository hook decides when the gate allows, is missing, or fails;
  - it never runs when the gate holds;
  - a non-executable one refuses with its path;
  - the pre-push hook receives Git's arguments and pushed refs.
- `scripts/quality/test/pre-push-plan.test.mjs`:
  - deletions are left out, and an unreadable line is refused;
  - each scope rule holds;
  - the ledger keeps the newest 200 runs.
- `scripts/quality/test/run-prettier-base.test.mjs`: against a base, Prettier checks only changed files and a path the frozen list released, and every file when the format changed.
- `scripts/quality/test/pre-push-check.test.mjs`, as Git runs it: a tag push passes, and the check refuses missing dependencies, a dirty worktree, and a branch other than the checked-out one.
- The timings above come from `node scripts/quality/pre-push-check.mjs` on this branch.

## Rollout

1. This ADR, reviewed by Bora and accepted by the product owner, together with the hook and the check (Sena).
2. The provider hook denies `git push --no-verify` from an agent's session and records `git_push_verify_skipped` (Noel).
3. One integration main: effects build on `origin/main`, and new worktrees stop replaying local commits (Juno, who wrote the local-base migration).
4. The merge queue, candidate refresh only on changed inputs, and quality reuse on the release pull request (Sena). Turning on the merge queue is a repository setting, recorded with its undo.
