# ADR-0851: Record installed CLI runs as evidence for work

Status: `proposed`
Decision date: 2026-12-19
Related: [ADR-0846](0846-judge-the-worker-roles-checks-on-work-done.md), [ADR-0700](0700-call-agents-only-when-work-changes.md), [work commands](../../../specifications/knowledge/work-records/commands.md#role-checks), `pli_785f456a`, `pli_1ad10a0d`

## Context

ADR-0846 added the `installed_app` role check category: a run of the installed product whose build holds the work's commit. It left the category without a reader, so every `installed_app` check was `unknown` as `role_check_unread`. Nothing recorded which installed build ran, for which work, or how the run ended. A person or agent could run the installed CLI by hand, but `work done` had nothing it could read afterwards.

A verified release install already writes `lervo-host-install.json` into its install directory. The file names the release tag and the full commit the release was built from. A development build or a checkout's `dist` has no such file.

## Decision

1. `lervo work installed [<item-id>] --check <check-id> -- <lervo argument>...` runs the CLI that received the command, its own entry under the same Node.js, with the arguments after `--`. It passes the program's output through unchanged and exits with the program's exit code. It takes no `--json`, since the program's own output is on stdout.
2. The running CLI is an installed release only when the first `lervo-host-install.json` above the physical path of its entry names `v<its version>` and a 40-character commit. Any other CLI runs nothing and fails with `work_installed_unknown`, since its run would be no evidence of the installed product.
3. The run is recorded for the named work, else for the work this turn is for. A review's run is recorded for the work the review reviews, the same work `work done` judges. Work that is not recorded fails with `work_installed_item_unknown` before anything runs.
4. The run is evidence for one check: the `installed_app` check of the judged work's worker's role that `--check` names. The person or agent who runs it says what it proves; Lervo does not guess it from the arguments. A check the role does not name fails with `work_installed_check_unknown` and names the role's `installed_app` checks; a role that does not read fails with `work_installed_role_unreadable`. Both fail before anything runs.
5. Each run is one line in `.lervo/state/work/installed-runs/<item-id>.jsonl` under the main checkout, owner-only. A line holds:
   - when the run started, the work item, the check, and the agent that ran it;
   - the product (`cli`), version, tag, and revision;
   - up to three leading lowercase words of the arguments, and a sha256 of the whole argument list (never the arguments themselves, and no output);
   - the exit code or the ending signal, and the duration.
6. A run that could not be recorded fails with `work_installed_unrecorded`, saying how the run ended.
7. The store is bounded:
   - a file past 64 KiB keeps its latest 50 runs;
   - creating a file removes every item file no run was added to within 90 days;
   - a file past 128 KiB was not written by this store, and reading it throws.
8. `installed_app` has a reader. Each check is judged for the work `work done` judges and the commit it names, from the runs recorded under that check's ID only:
   - no commit is `unknown` with `installed_run_no_commit`;
   - no run recorded for the check is `unknown` with `installed_run_unrecorded`;
   - runs whose revisions do not hold the commit are `unknown` with `installed_run_before_commit`, naming their tags.
   - Otherwise the latest run whose revision holds the commit decides: `passed` with `installed_run_passed` when it exited 0, else `failed` with `installed_run_failed`. The run is the evidence in both cases.
   - The detail counts the runs recorded for the work's other checks, so a check left unknown beside them says so.
9. A revision holds a commit when `git merge-base --is-ancestor <commit> <revision>` exits 0, and does not when it exits 1. Any other failure, such as a commit the checkout does not know, leaves the check `unknown` with `role_check_unreadable` and Git's message. A recorded line that does not read is skipped and counted in the check's detail.

## Rejected alternatives

- **Take the version from `lervo --version` alone.** A development build reports the same version as the release it precedes, so a run of uncommitted code would pass as the installed product. The install marker binds the run to the verified release's commit.
- **Record every installed CLI invocation automatically.** Every command would write host state, and most runs are not checks of any work. A run is evidence only when someone runs it for the work.
- **Keep the arguments and output.** They can hold private text. The command words and an argument digest tell runs apart without keeping that text.
- **Judge every `installed_app` check of a role from the work's latest run.** This was the first version of this decision. The reader never read the check: a `lervo --version` run passed a check that the installed ADE opens a conversation, and a later unrelated command that failed turned a passed check failed (Bora on #1886, 273c9acc7). A run proves only what it ran, so it is bound to the check it was run for.
- **Infer the check from the run's command words.** A requirement is prose, and matching words to it would be a guess no one can inspect. The runner names the check, and the evidence shows the command that ran for it.
- **Judge the work's commit only when the run's revision equals it.** The installed release is built from a later default-branch commit than the work's own commit, so equality would almost never hold. Ancestry says the release contains the change.

## Consequences

- `work done` judges `installed_app` checks from recorded runs; the other categories are still `unknown` as unread, except `tests`, which [ADR-0859](0859-record-test-runs-bound-to-the-works-commit-as-evidence.md) reads from recorded test runs.
- The installed ADE has no recorder yet. An ADE run cannot be recorded until the ADE writes the same run line with its own install identity. Until then an `installed_app` check about the ADE stays `unknown` as `installed_run_unrecorded`, which says the run is missing rather than failed. A CLI run recorded under such a check is the runner's explicit claim; its evidence names the CLI command and release, so a reviewer sees what it proves.
- No role source names `installed_app` yet (ADR-0846 decision 6). The reader changes no judgment until a role names the category, and until then every `work installed` fails with `work_installed_check_unknown`.

## Verification

- `work-installed-runs.test.ts`:
  - the install marker decides the release, and a missing marker or one for another version is no installed release;
  - the store keeps items apart, owner-only, counts lines that do not read, keeps the latest runs past its bound, prunes files past the retention, and refuses a file it did not bound;
  - the reader is `unknown` without a commit, a run, or a release holding the commit; it judges the latest holding run as `passed` or `failed` with the run as evidence; it says unread lines, and is unreadable when Git cannot tell;
  - each check reads only the runs recorded under its ID: a run for one check neither passes another nor fails it, and the work's runs are read once;
  - `--check` takes only an `installed_app` check of the worker's role, and a role that does not read is said apart;
  - Git ancestry holds an ancestor and not a later commit, and throws for an unknown commit;
  - `runInstalledWork` records the release, the revision, the command words, and how the run ended, never the argument values; it runs nothing outside an installed release, and says a run it could not record;
  - a reviewer's run is recorded for the reviewed work, and `installed` takes no `--json`.
- `work-command.test.ts`: `installed` naming a check the worker's role does not name runs nothing and records nothing.
- `work-role-checks.test.ts`: the subject names the judged work's record, and an `installed_app` check without runs is `installed_run_unrecorded`.

## Follow-up

- Record installed ADE runs with the ADE's install identity, so `installed_app` checks about the ADE can be judged.
