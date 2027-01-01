# Decision record comparison

This contract implements [ADR-0930](../../../decisions/knowledge/documents/links/0930-compare-each-new-decision-record-with-the-older-ones.md). [ADR-1065](../../../decisions/knowledge/documents/links/1065-compare-decision-records-beside-the-cycles.md) decides when it runs. Lervo compares what a new decision record decides with what the older ones decide, and shows a difference that neither header declares.

## What is compared

A decision record is a Markdown document with its own ADR number, read as the [relation web](../../../specs/repository-knowledge-compilation/relation-web.md) reads it. `packages/repository-knowledge/src/decision-record-text.ts` names a record by the hash of its text without header lines and its own number. `packages/repository-knowledge/src/decision-comparison-older-records.ts` lists the older records in force, newest first, without those whose change is already declared. A merged record is compared with the ones numbered below it; one not merged yet is compared with all of them. Older records are listed and read as the default branch holds them, whatever the main checkout's working tree says.

## Questions and answers

`packages/repository-knowledge/src/decision-comparison-contract.ts` owns the three questions, their response schemas, and the limits:

- `pick` reads the new record and the older paths, and names at most 8. Records linked under `Related:` are added.
- `judge` reads at most 5 older records, or 200,000 bytes of them.
- `confirm` reads one older record in a new session, without the first answer.

An answer that differs must quote both records word for word; otherwise the pair is `unknown`. A record the answer leaves out is `unknown` too, and so is an older record over 120,000 bytes. `packages/repository-knowledge-runtime/src/decision-comparison-questions.ts` asks the next open question and saves the answer, its calls, and its tokens.

## Beside the cycles

`packages/repository-knowledge-runtime/src/decision-comparison-pass.ts` runs one pass: it reads what is due, then asks one question after another while no other background call runs. A requested decision goes before a merged one nobody asked about, and both share 480 calls in a UTC day: requested decisions may use all of them, and the others at most 240, only while no requested one can be asked about ([ADR-1121](../../../decisions/knowledge/documents/links/1121-let-requested-comparisons-use-the-whole-day.md)). A pass starts no call after 5 minutes. Its result says how many calls ran, how many decisions are still open, and why it ended: `no_records`, `none_due`, `budget_spent`, `time_spent`, `request_arrived`, `deferred`, `stopped`, or `relation_web_stale`. `packages/repository-knowledge-runtime/src/relation-web-at-head.ts` gives a pass and the back-link step the web that describes `HEAD`.

`packages/repository-knowledge-runtime/src/resident-decision-comparison.ts` decides when the next pass runs, on the schedule in `packages/repository-knowledge-runtime/src/resident-passes.ts` that the check of agents' memory uses too. The pass itself runs in the process that judges beside the cycles ([ADR-1147](../../../decisions/knowledge/maintenance/cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md)) and answers with its result and the requests it read. A request written to the store brings the next pass forward. `apps/cli/src/resident-decision-comparison-line.ts` writes a pass to the host log as `decisionComparison`.

`packages/repository-knowledge-runtime/src/decision-merged-records.ts` reads the merged records from the default branch's commit: their text, their hashes, and the relations their headers state. It lists the branch once and reads only the documents whose object changed since the last time. The branch is the copy on `origin`, else on the remote the local branch follows, else on the only remote that has it, else the local one. A record a branch added is neither listed as an older record nor compared by the backlog; one a branch or an unsaved edit changed is read as it was merged.

Before a pass asks anything, it asks again each answered pair whose older record's merged decision changed, and adds to a draft that merged the older records that joined the default branch since they were picked for it.

A request ends when its decision is merged, its checkout or its object is gone, or it is 30 days old. When Git cannot run, the request stays. `packages/repository-knowledge-runtime/src/decision-comparison-requests.ts` orders them: a record the default branch does not have, an edit of one it has, then a request whose checkout no longer holds what it asked about, each oldest first.

`packages/repository-knowledge/src/decision-comparison-store.ts` reads and writes the private state, and `packages/repository-knowledge/src/decision-comparison-rows.ts` says what each row holds. `packages/repository-knowledge/src/decision-comparison-database.ts` owns its file, `.lervo/state/decision-comparisons.sqlite`, and notes when it had to start an unusable one again. One process at a time replaces such a file, under a lock on `decision-comparisons.sqlite.restart-lock` beside it; a process that waited keeps the file another one just started. The next file is complete, with the restart noted in it, before it takes the unusable file's place, so a process that stops midway loses no notice. Opening reads the list of tables, not every page. A step that meets a damaged page behind it fails with its own code and starts the file again, and the next step says so. When the file cannot be started again, the step fails with `decision_comparison_restart_failed` and what stopped it, and the damaged file stays for the next step to try.

## Where the agent sees it

`apps/cli/src/decision-comparison-checkout.ts` connects a checkout to that state, and `packages/repository-knowledge/src/decision-comparison-notice.ts` decides whether a difference still stands, what ended without an answer, and how each is worded.

- **Commit:** the gate notes the staged decision records within 1 second. It leaves out those the default branch already holds as they are, so a commit that merges that branch asks only about the checkout's own decisions. Without Lervo's `pre-commit` hook, the provider hook notes the working bytes before the command, and finding out which of the two runs counts toward the same second.
- **First `Stop`:** shows each difference and each unknown comparison once, in the same block as the other turn-end checks. It waits for no answer. After a restart that lost the checkout's requests, one `Stop` also names the records not compared yet.
- **Push and merge:** the provider hook shows every difference that stands, every unknown comparison, and the records not compared yet, within 500 ms. It does not refuse the command.
- **After the state was started again:** the first of these steps asks again for the decision records the checkout committed or staged since it left the default branch. A commit asks again only for what was committed before it, and then notes its own records. When it could not list the earlier ones, it also notes the commit it stood at, and the next step lists them. Only what that commit had already added or changed counts as lost. Whatever the `Stop`, push, or merge says then carries `decision_comparison_restarted` with the time.
- **When Git cannot list those records:** what the state still holds is shown, and each push, merge, and `lervo knowledge decisions` adds `decision_comparison_unlisted`, until the list can be read. A `Stop` leaves that line to them. A branch that shares no commit with the default branch stays in this state.

Waiting for a store another process holds counts toward these limits. A message shows at most 3 entries of a kind and counts the rest.

## A merged decision that still says proposed

[ADR-0995](../../../decisions/knowledge/documents/links/0995-name-a-merged-decision-that-still-says-proposed.md) covers the records no comparison reaches, because a `proposed` record declares nothing. Before a push and a merge, the provider hook names each `proposed` record that a code line the branch adds cites, or that the branch changes together with a code path the record names. The message carries `decision_left_proposed`. It ends when the status is `accepted`, or when the `Status:` line says in parentheses what is missing.

`packages/repository-knowledge/src/decision-status-notice.ts` owns the decision and the words, `packages/repository-knowledge-runtime/src/decision-landing-change.ts` reads what the branch adds, and `apps/cli/src/decision-status-checkout.ts` connects them to the hook within 500 ms. `packages/repository-knowledge-runtime/src/decision-record-names.ts` finds a cited record by the number in its file name. `apps/cli/src/decision-names-file.ts` keeps those names between checks, so that a check reads what changed since the last one and not every file name. When they cannot be kept, the message adds `decision_names_unkept` with the reason; what the check found still stands.

A check that takes longer says `decision_status_timeout`, and one that fails says `decision_status_unreadable` with the reason. The message says that the answer is unknown, and `apps/cli/src/decision-status-unfinished.ts` keeps the check with the commits it is about. The turn's first `Stop` in that checkout makes it again within 5 seconds and shows what it finds. If it fails again, it holds that `Stop` once, and `lervo knowledge decisions` shows it and tries it again until it finishes. A kept file that holds no check is reported once with its path and removed.

The same `Stop` checks the newest head of each branch that the turn pushed, as Lervo's `pre-push` hook noted it. This covers a command that commits and pushes at once, and a push that names another branch. A head that the default branch already holds is compared with where that branch stood before it took the head, so a push to the default branch itself is covered too. An earlier head of the same turn is checked as well when the default branch has taken it. The record lists what it does not cover.

## Commands

- `lervo knowledge decisions [--root <path>] [--json]` first makes the branch checks again that pushes and merges in this checkout went on without, and gives their result as `statusChecks`. It then shows how many merged records are compared, how many ended with a part unknown, how many are not compared yet, the pairs by state, kept pairs, calls and tokens, and every undeclared difference and unknown comparison of the checkout and of the merged records. `packages/repository-knowledge/src/decision-comparison-report.ts` counts them. Calls whose tokens the provider did not report are counted apart.
- `lervo knowledge decisions keep <new-record> <older-record> --reason <text>` records that both can be followed as written.

`apps/cli/src/knowledge-decisions-command.ts` owns both.

## The line in the older record

When a merged, accepted record differs and no header says so, the [back-link step](operations.md) inserts `Amended by:` into the older record. The candidate's claim names the comparison as its source. A line that was reverted, a kept pair, and a `proposed` record write nothing.
