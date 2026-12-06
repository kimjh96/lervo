# ADR-0718: Merge only up-to-date pull requests and keep Actions API headroom for releases

Status: `proposed`
Decision date: 2026-12-04
Amended by: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 1: `strict` stays off)
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) (step 3: an up-to-date branch no longer waits for step 4's measurement; the host runs scoped checks only)
Related: [ADR-0522](../0522-reuse-ci-verification-for-identical-content.md), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), owner rule `rule_71ba2fb394f82b0827829cd2`

## Context

On 2026-12-04, main ran the full suite again on trees that a pull request had verified, and release preparation could not tag. Both had one cause: the Actions token ran out. GitHub gives `GITHUB_TOKEN` 1,000 requests an hour per repository, and every workflow shares them.

- **Code quality 47314631251**, the push of `1dd902814`, the merge of #1135. Its tree `e739d79` is the tree #1135's run 47310914737 verified, and that run's tests receipt existed. The reuse lookup got `API rate limit exceeded for installation` (HTTP 403) and returned no run, so all four shards ran again. The receipt said only `reusedRuns: null`.
- **Code quality 47306344716**, the push of `ed861ba`, the merge of #1113. Tests were reused. But #1113 was tested on a `main` from before a release merge, so its tree `69be580` differed from main's `a11b35`, and the build and quality checks ran again.
- **Release preparation 47294166906, 47295607467, and 47311066532.** Admission (08:03Z, 08:13Z) and the candidate and tag steps (09:55Z) got the same HTTP 403 after up to 15 minutes of retries, so no tag was made.

The largest spender is the `Test reuse shadow` job (ADR-0565), which only observes. For each run it lists every Code quality run of the last 30 hours. GitHub held 496 of them that day, and the job reads each one's artifacts and jobs. That is about 1,000 requests before any download, more than the token's whole hour. It runs after every Code quality run whose tests were not reused. On 2026-12-04 it failed on the limit itself, as in run 47310914737. The rest per Code quality run is about 15 requests: `actions/setup-node` reads its version manifest once per job, and the reuse and native-runtime lookups read a few receipts. Over that day GitHub ran 307 Commit convention, 249 Code quality, 179 CLI release matrix, and 76 release preparation runs.

In the same days, agents ran the whole-repository `pnpm quality:check` before finishing, as AGENTS.md told them. With many agents at once, the owner's Mac reached a load average of 35.

## Decision

1. **Merge only an up-to-date pull request.** Branch protection on `main` sets `required_status_checks` to `strict: true` with no required context. A pull request whose head does not contain `main` cannot merge until it is updated. Its run then tests the tree that lands, so the main push finds that tree's receipts. The product owner asked for this on 2026-12-04, ahead of ADR-0704's measurement. That day's main pushes are the measurement: each one that ran the full suite cost 17 to 21 minutes, against one update and rerun of the pull request. ADR-0704's required `CI verification (lervo-ci-v1)` check with `enforce_admins: true` stays with its step 4, because the release pull request's merge path must be checked first. Until then `enforce_admins` is false, so `gh pr merge --admin` remains a visible way past the rule if a release merge is stuck. Undo: `gh api -X DELETE repos/kimjh96/lervo/branches/main/protection`, which restores the unprotected `main` of before. Once step 4 adds its required check, the same call would remove that too; undo then means `PUT` with `strict: false`.

   GitHub documents up-to-date branches as an option of required status checks, so whether it blocks a merge with no required context must be observed, not assumed. If a probe pull request behind `main` shows no `BEHIND` or still merges without `--admin`, that merge is reverted and the rule takes one required context, `GitGuardian Security Checks` (Sena, 2026-12-04). It is the only check that reaches the bot-made release pull request within seconds. A check from this repository's workflows would hold that pull request at `action_required`, and ADR-0704 step 4's `CI verification (lervo-ci-v1)` waits until the release merge path is checked. The check is pinned to its app, `checks: [{context: "GitGuardian Security Checks", app_id: 46505}]`, so a commit status of the same name from anyone with write access cannot satisfy it. While GitGuardian is down, a merge goes through `gh pr merge --admin` and says so on the pull request.

2. **Optional API spending leaves 250 requests for releases.** `scripts/quality/lib/github-api-budget.mjs` reads the token's remaining requests from `rate_limit`, which GitHub does not count. One release path, from admission through candidate, tag and matrix publication, makes under 100 requests, so the reserve covers a few in one hour. The test reuse shadow loads its history only when the requests left after the reserve pay for the run list and 8 requests per run. Otherwise it records `ci_test_history_api_budget` and reports an incomplete history, which already means every file reruns. It never fails a run.

   One reading before loading does not bound shadows that start together (2026-12-06). Two shadow jobs read the same count at 16:33Z and each passed the gate. One loaded 310 of about 470 runs in the window by 16:36Z. The other was refused with `API rate limit exceeded for installation` at 16:39:39Z, and release admission was refused at 16:41:42Z. That hour held 141 workflow runs: 48 Commit convention, 30 Code quality, 24 CLI release matrix, 20 Code quality after a base change, 8 ADE, 5 Main guard, 4 release preparation, and 2 ADE review. Besides the shadows, each spends the few requests decision 3 lists. One shadow that loads its window spends 2 requests per run to inspect it and up to 6 more per run to download it, up to about 2,800 for that window. So the shadow now reads the budget again before every 8 runs it starts. It stops unless what is left above the reserve pays for 16 runs, the 8 in flight and the next 8. Once stopped, it does not resume when the hour resets, because the runs it skipped would be missing from a history called complete. Release admission, candidate and tag steps, the reuse lookups, and the native-runtime lookup do not check the budget. Each of them spends a few requests, and those requests decide whether a release ships or a full suite runs.

3. **No workflow gives `actions/setup-node` the Actions token.** After the shadow gate merged, main pushes at about 12:00Z and 12:20Z still logged `reuseLookup: refused`. In the hour to 12:22Z, GitHub ran 20 Code quality runs (5 of them after a base change), 19 Commit convention, 7 release preparation, 7 CLI release matrix, 4 ADE, and 3 ADE review runs. `actions/setup-node` reads its version manifest from the GitHub API with the token it is given, once per job. That is about 13 reads per Code quality run and 25 steps across the workflows, about 350 requests an hour, the largest spender left. Every setup-node step now sets `token: ''`. The manifest read is then unauthenticated and counts against the runner's own address, and on refusal setup-node downloads the same pinned version from nodejs.org, as the logs of 2026-12-04 show.
4. **A refused reuse lookup is reported, not taken for a missing receipt.** One plan reads each API path once, since the tests, build and distribution receipts of one tree usually name the same run. With one receipt for each component, that cuts its reads from 9 to 5. The plan output and the CI receipt carry `reuseLookup`:
   - `read`: every lookup was answered, so a null in `reusedRuns` means no verified run was found.
   - `skipped`: the plan sent no request, as on the daily audit or a scope below full, so a null says nothing about earlier runs.
   - `refused`: GitHub refused at least one request, so a null may hide a verified run. The plan also writes a `CI reuse lookup` warning.
   - `unknown`: an older plan without the field.

   The field holds no path, message or token. The run still verifies everything itself, as before.

5. **The host runs checks scaled to the change.** AGENTS.md points completion at the pre-push check, which runs ESLint and Prettier on the changed files only. It tells agents not to run whole-repository `pnpm quality:check`, `pnpm lint`, or the full test suite on the host, because CI runs them on every pull request. Agents run the tests they touched. The code convention, pull request contract and template, repository-scripts guide, fleet release guide, and release skill say the same.

## Consequences

- A pull request that `main` passed must be updated and run again before it merges. In exchange, `main` reuses its verification instead of running 17 to 21 minutes again.
- Under load, the shadow report says that its history is incomplete for lack of budget, instead of failing on the limit after spending it.
- Release tagging no longer competes with the shadow for the last requests of an hour.

## Limits

- The reserve holds only while the other spenders stay small. What remains are the reuse and native-runtime lookups, artifact downloads across runs, release steps, and attestations, each a few requests per run.
- With no required context, protection does not yet require a passing check. That stays in ADR-0704 step 4.
- At 2026-12-04's volume the shadow never loads its history. Above the reserve at most 750 requests are left, which pay for 93 runs at 8 each, and 249 Code quality runs fell in that day's 30-hour window. So ADR-0565 Stage 2's 14-day comparison cannot start until one shadow run costs far less. That is follow-up work pli_26f915f5.
- The 1,000-request hour above does not match what the token reported on 2026-12-06. The 16:33Z gate needed 8 requests for each of about 470 runs above the reserve, so the token reported at least 4,000 left. The reserve stays at 250, since the release path's cost has not changed. How large the limit is does not decide whether the shadow loads; the reading does.
- Shadows that read the budget at the same moment can each still spend one batch past what the check required. With two at once the reserve holds, as the test shows.

## Verification

- `scripts/quality/test/ci-test-shadow-run.test.mjs`: with an unreadable budget or nothing above the reserve, the shadow reads no run list. With too little to load every run, it stops after the list. With exactly enough, it loads the whole history. With 249 runs and the token's whole hour, it stops with `ci_test_history_api_budget`. Two shadows that pass the gate with one reading both stop with `ci_test_history_api_budget`, and the shared token keeps the reserve. When other work spends the token during downloads, the shadow stops after one batch of 8. It does not resume when the hour resets.
- `scripts/quality/test/ci-content-reuse.test.mjs`: a second component's lookup reads nothing again, a rate-limited read is listed as refused, and the daily audit and a scope below full report `skipped`.
- `scripts/quality/test/code-quality-workflow.test.mjs`: every `actions/setup-node` step in every workflow sets `token: ''`.
- `scripts/quality/test/pre-push-plan.test.mjs`: AGENTS.md points at the pre-push check and not at a whole-repository `pnpm quality:check`, and that check lints only the changed source. The code convention, repository-scripts guide, fleet release guide, and release skill send agents to the pre-push check. The pull request template and contract take the Code quality run as the evidence for `pnpm quality:check`.
- A main push of an up-to-date pull request's merge logs `reuseLookup: read` and fills `reusedRuns`. The product owner holds v0.85.0 until this is observed.
- After the change, `gh api repos/kimjh96/lervo/branches/main/protection` shows `strict: true`. A probe pull request behind `main` reports `mergeStateStatus: BEHIND`, and `gh pr merge` without `--admin` is refused for it.
