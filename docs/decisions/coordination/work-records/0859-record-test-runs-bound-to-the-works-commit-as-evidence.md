# ADR-0859: Record test runs bound to the work's commit as evidence

Status: `accepted`
Decision date: 2026-12-20
Related: [ADR-0846](0846-judge-the-worker-roles-checks-on-work-done.md), [ADR-0851](0851-record-installed-cli-runs-as-evidence-for-work.md), [ADR-0700](0700-call-agents-only-when-work-changes.md), [role checks](../../../specifications/knowledge/work-records/role-checks.md), `pli_8ccdf80f`

## Context

ADR-0846 added the `tests` role check category: a run of the tests the work's change affects, bound to the work's commit. It left the category without a reader, so every `tests` check was `unknown` as `role_check_unread`. It rejected reading the commit's CI check runs from a forge, since work records do not call a forge (ADR-0700). Nothing else recorded which tests ran, on which commit, or how they ended.

ADR-0851 gave `installed_app` a reader of runs recorded for the work under a check's ID. A test run is bound to the work differently: it runs the checkout, not a release, so the commit it tested is the checkout's `HEAD`, and only while no tracked file differs from it.

## Decision

1. `lervo work tested [<item-id>] --check <check-id> -- <program> [<argument>...]` runs the program in the caller's directory with the caller's environment. It passes the program's output through unchanged and exits with the program's exit code. It takes no `--json`, since the program's own output is on stdout.
2. Before the program runs, Git names the full commit `HEAD` points to, the tracked files that differ from it, staged or not, and the untracked files Git does not ignore, across the whole worktree wherever in it the program starts. A committed check can load an untracked file, even one outside the directory it runs in, so a run beside one tests bytes no commit holds.
   - Any such path fails with `work_tested_uncommitted`, naming the first five paths and counting the rest, and nothing runs: such a run would test no commit.
   - A checkout Git cannot read fails with `work_tested_checkout_unreadable`, and a program that does not start fails with `work_tested_unstarted`; neither records a run.
3. After the program ends, Git reads the checkout again.
   - The run is `unchanged` only when `HEAD` names the same commit and no path differs from it, tracked or untracked and not ignored.
   - The checkout is read only before and after the run: a file changed and restored while the program runs is not seen.
   - A run that ends with either changed, or with a checkout Git cannot read, is recorded with `unchanged: false` and is evidence for no commit; the command says so.
4. The run is recorded for the named work, else the work this turn is for; a review's run is recorded for the work the review reviews (ADR-0851 decision 3). It is evidence for the `tests` check of the judged work's worker's role that `--check` names. These fail before anything runs:
   - work that is not recorded, with `work_tested_item_unknown`;
   - a check the role does not name, with `work_tested_check_unknown`;
   - a role that does not read, with `work_tested_role_unreadable`.
5. Each run is one line in `.lervo/state/work/test-runs/<item-id>.jsonl` under the main checkout, in the same bounded owner-only store as installed runs (ADR-0851 decision 7). A line holds:
   - when the run started, the work item, the check, and the agent that ran it;
   - the full commit and whether the checkout stayed `unchanged`;
   - up to three leading lowercase words of the program and its arguments, and a sha256 of the whole list, never the arguments themselves and no output;
   - the exit code or the ending signal, and the duration.
6. A run that could not be recorded fails with `work_tested_unrecorded`, saying how the run ended.
7. `tests` has a reader. Each check is judged for the work `work done` judges and the commit it names, from the runs recorded under that check's ID only, and never from a forge:
   - no commit is `unknown` with `test_run_no_commit`;
   - no run recorded for the check is `unknown` with `test_run_unrecorded`;
   - runs none of which ran the work's commit with the checkout unchanged are `unknown` with `test_run_other_commit`, counting those of other commits and those of the commit with the checkout changed;
   - otherwise the latest unchanged run of the commit decides: `passed` with `test_run_passed` when it exited 0, else `failed` with `test_run_failed`. The run is the evidence in both cases.

   The detail counts runs recorded for the work's other checks, runs of the commit with the checkout changed, and recorded lines that did not read.

8. A run's commit must equal the work's commit. The work may name an abbreviated commit, so Git names its full commit with `rev-parse --verify`. A commit Git does not know leaves the check `unknown` with `role_check_unreadable` and Git's message.

## Rejected alternatives

- **Read the commit's CI check runs from GitHub.** ADR-0846 rejected this: a move would wait on a forge and judge by what it reports rather than what Lervo recorded. CI still runs every check before a merge; this reader answers what the worker ran on its commit.
- **Judge by ancestry, as `installed_app` does.** An installed release is built from a later commit than the work's own, so ADR-0851 judges ancestry. A test run on a later commit tested more than the work, and one on an earlier commit tested less, so only the exact commit counts.
- **Record runs on a checkout with tracked changes, marked dirty.** Such a run tested content no commit holds and would be recorded only to be ignored. Refusing first lets the worker commit and run again, which is the run that counts.
- **Leave untracked files unread.** This assumed that build output, caches, and scratch files would refuse almost every run, but `.gitignore` ignores them: 46 of the 48 checkouts on the owner's Mac held no untracked file Git does not ignore (Bora on #1926). Unread, a committed check that loads an untracked helper passed on this Mac and failed on a clean clone, and the run counted as the commit's evidence. Ignored files stay unread, as Git does for a commit.
- **Wrap only known test runners.** Recognising Vitest, pnpm scripts, or other runners by name would grow a list case by case. The worker names the check, and the evidence shows the command words that ran for it.

## Consequences

- `work done` judges `tests` checks from recorded runs; categories other than `tests` and `installed_app` are still `unknown` as unread.
- No role source names `tests` yet (ADR-0846 decision 6). The reader changes no judgment until a role names the category, and until then every `work tested` fails with `work_tested_check_unknown`.
- `work installed` and `work tested` resolve their work and check through one module with codes named for each action, and their run stores share one bounded store with a directory each.

## Verification

- `work-test-runs.test.ts`:
  - Store: keeps items apart, owner-only, and skips and counts a line with an abbreviated commit, without `unchanged`, or that does not read.
  - Reader:
    - is `unknown` without a commit, a run, or an unchanged run of the commit;
    - judges the latest unchanged run of the commit as `passed` or `failed` with the run as evidence;
    - never judges on a changed run, and counts it;
    - reads only each check's own runs, and reads the work's runs and full commit once;
    - judges an abbreviated work commit by its full commit, and a commit Git cannot name is unreadable.
  - Git: names `HEAD`'s full commit, each tracked change, staged or not, and each untracked file it does not ignore, never an ignored one, across the whole worktree with paths from its top when read from a subdirectory; names the full commit of an abbreviation.
  - `runTestedWork`:
    - records the commit, the command words, and how the run ended, never the argument values;
    - runs nothing on a changed checkout, nor beside an untracked file that a committed check loads, from the top or from a subdirectory;
    - records a run whose checkout changed, or could not be read afterwards, as evidence for no commit;
    - says a checkout it could not read, a program that did not start, and a run not recorded;
    - records a real program run in a Git checkout with its exit code.
  - `tested`: takes `--check` and no `--json`; a reviewer's run is recorded for the reviewed work; `--check` takes only a `tests` check of the worker's role.
- `work-role-checks.test.ts`: a `tests` check without runs is `test_run_unrecorded`.
- `work-installed-runs.test.ts`: `installed` keeps its codes and behaviour through the shared module.

## Follow-up

- After a release that reads `tests` is installed on every repository, add a `tests` check to `core-engineer` and `ade-engineer` (ADR-0846 follow-up).
