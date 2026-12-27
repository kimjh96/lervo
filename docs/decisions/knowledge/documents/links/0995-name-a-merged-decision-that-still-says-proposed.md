# ADR-0995: Name a decision that still says proposed when its code merges

Status: `accepted`
Decision date: 2026-12-26
Related: [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md), [ADR-0716](../freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [ADR-0930](0930-compare-each-new-decision-record-with-the-older-ones.md), [ADR-0789](../../../coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md) and [ADR-0795](../../../coordination/work-records/0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md) (the pushed heads)

## Context

A `proposed` record declares nothing. The back-link step writes no line from it (ADR-0631), the relation web marks no document because of it, and a new record is not compared with it as an older one (ADR-0930). That is right for a proposal, and wrong for a record whose code is already on the default branch.

On 2026-12-26, 81 of this repository's 958 decision records on `main` said `proposed`. Of the 78 left after three were accepted, 72 had reached `main` in the same pull request as source files. Every reader of the status skipped these records without a word: `decision-comparison-older-records.ts` leaves them out of the older records, `document-lifecycle-resolution.ts` leaves out what they supersede, and `relation-web-suspects.ts` acts only once a record becomes `accepted`. Nothing asked for the status when the code merged.

## Decision

1. **Before a push and a merge, Lervo names each `proposed` record whose code the branch carries.** Code belongs to a record in either of two cases:
   - a line the branch adds to a file that is not a document cites the record's `ADR-NNNN`;
   - the branch changes the record, and the record names the path of a file that is not a document and that the branch also changes.
2. **The author settles it in the header.** The status becomes `accepted`, or the `Status:` line says what is missing in parentheses after the word, such as `Status: proposed (step 2 is not built)`. A record that says so is not named again.
3. **It refuses nothing and changes no record.** Only the author knows whether the code is the whole decision.
4. **A check that does not finish is kept and made again.** The push or the merge goes on after 500 ms and the message says that the answer is unknown. Lervo keeps the two commits to compare, and the turn's first `Stop` in that checkout compares them within 5 seconds. A check that fails there too holds that `Stop` once and stays kept. `lervo knowledge decisions` tries every kept check again and shows what each one finds or why it failed.
5. **The turn's first `Stop` also checks the branch heads that the turn pushed.** The check before a push reads the checkout's `HEAD` before the command runs. It misses a commit made by the same command, and a push that names another branch. Lervo's `pre-push` hook writes each head that a push may send to `lervo/pushed` (ADR-0789, ADR-0795). The `Stop` reads the lines written since the turn started and checks these heads, each on its own:
   - the newest head of each branch;
   - every earlier head that the default branch has taken since, because what it brought is no longer in what the newest head adds. Its records are read from the newest head, so a status settled later in the turn counts.

   A head that the default branch does not hold is compared with that branch as it is now. A head that it holds is compared with where it stood before it took that head. The `Stop` leaves the marker for the turn's end to claim.

The branch is what `HEAD` adds since it left the default branch. The check reads that difference and the records the branch edits or cites. When an added line cites a number, it also finds the record of that number by its file name. The names of the numbered documents are kept with the commit they are about, and the next check changes them by what Git says was added and deleted between that commit and its own. Only the first check in a repository lists every file name the commit holds, and so does one that cannot use the kept names. It reads every name and every record from the commit it is about, because the checkout may be on another branch by the time a kept check is made. A push to the default branch, and a merge that follows a push, move that branch onto the pushed head, and the two then no longer differ. So when the default branch holds the head, a check made after a push reads from Git's own log of that branch (the reflog of its local copy) where it stood before. That is the state before the update that put the branch on the head. When no update since the push names the head, as after a merge commit on the server, it is the state before the first update since then. A fresh clone has no log until the branch first moves, and that first entry also names the commit before it. A kept check that does not know its commits does the same. A turn that pushed nothing and kept nothing only looks for the two marker paths at its `Stop`.

`packages/repository-knowledge/src/decision-status-notice.ts` owns which records are named and the words. `packages/repository-knowledge-runtime/src/decision-landing-change.ts` reads the branch, and `packages/repository-knowledge-runtime/src/decision-record-names.ts` finds the numbered documents of a commit. `apps/cli/src/decision-names-file.ts` keeps their names. `checkoutRangeBefore` in `packages/repository-knowledge-runtime/src/decision-merged-records.ts` finds where the default branch stood. `apps/cli/src/decision-status-checkout.ts` connects them to the provider hook, the `Stop`, and the command, and `apps/cli/src/decision-status-unfinished.ts` keeps the unfinished checks. `apps/cli/src/decision-status-text.ts` owns the words about them.

## States, privacy, and failure meaning

- `decision_left_proposed` marks the message. It names record paths and code paths of the checkout.
- `decision_status_timeout` means that the check did not finish in its time, and `decision_status_unreadable` that it failed, with Git's or the file system's reason. The code comes first. In both cases whether a record was left proposed is unknown.
- A kept check is one file in `lervo/decision-status-unfinished/` under the checkout's Git directory, named by the commit it is about. It holds the time, the code, the reason, the two commits, and whether a `Stop` already said that it failed again. It is not repository content, records no event, and never leaves the host. It is removed once a check of that commit finishes. A checkout keeps the newest 20, and the message that drops an older one names its commit and code. When the file cannot be written, the message says so. A project without Git keeps none, and its `Stop` is not held.
- A kept file that does not hold a check is reported once, as `decision_status_unreadable` with its path and the reason, and is then removed. The other kept checks are still made. Which commit it was about is lost, so the message sends the author to the `Status:` lines. If the file cannot be removed either, each `Stop` says so until it can.
- The names of the numbered documents are one file, `lervo/decision-names.json`, in the Git directory that all worktrees of the repository share. It holds one commit ID and the paths of that commit's documents whose names start with a decision number, and no document text. It is not repository content, records no event, never leaves the host, and can be deleted at any time. A check replaces it whole. When it is missing, does not read, has another shape, or names a commit Git no longer has, the check lists the whole commit again. When it cannot be written, the answer is the same and the message adds `decision_names_unkept` with the file system's reason, because every check then lists the whole commit until the file can be written.

## Evidence

The rule was replayed over the 1,160 merges to `main` from 2026-12-04 to 2026-12-26. A merge that changed a `proposed` record happened 211 times, and 208 of those records did not say what was missing. The rule names 147 of these 211: 126 by a cited number and 92 by a named path, some by both. The others were mostly edits of header lines. It would have named 73 of the 81 records. Of the other eight, four merged before the replayed period and four are named by neither signal. These numbers are what the rule names when it reads a merge. They are not how many the hook reaches: that also depends on where and how the branch was pushed, and it is not measured.

A command that commits and pushes at once is common here: about 843 of 1,889 push commands in the five days before 2026-12-26, counted from the text of the commands. This is why the `Stop` reads the pushed heads.

Reading the branch for each of the newest 200 merges, one run each in a clone on one Mac with a load average of 17 to 19, took a median of 73 ms, 129 ms at the 95th percentile, and 466 ms at most. None passed the 500 ms limit. An earlier form that ran one more Git process passed the limit in 78 of 400 merges while the load was higher, so a busy Mac can reach it, and a kept check then finishes later. The time in an installed hook and the time added to a `Stop` are not measured.

Those times are from a form that looked for a cited record in the checkout's index. Reading the names from the commit was measured beside it on the same 200 merges, in turn, with a load average of 37 to 40: the median was 142 ms against 135 ms, the 95th percentile 203 ms against 188 ms, and neither passed 500 ms. Both named the same records in every merge. That listing was the one part whose cost followed the files the commit holds.

Keeping the names removed that growth. The whole read of a branch that cites one number was timed in two made repositories of different files, each with 1,000 records, on one Mac with a load average of 32 to 38. The three forms ran in turn, 40 times each, and found the same record every time:

| Files   | Form                      | Median   | 95th percentile | Most     |
| ------- | ------------------------- | -------- | --------------- | -------- |
| 10,000  | Lists every name          | 57.1 ms  | 72.6 ms         | 94.1 ms  |
| 10,000  | First check, nothing kept | 58.6 ms  | 76.7 ms         | 207.2 ms |
| 10,000  | Later check               | 51.0 ms  | 65.0 ms         | 66.9 ms  |
| 100,000 | Lists every name          | 106.1 ms | 155.2 ms        | 162.5 ms |
| 100,000 | First check, nothing kept | 103.4 ms | 173.2 ms        | 210.3 ms |
| 100,000 | Later check               | 52.8 ms  | 66.5 ms         | 159.2 ms |

On this repository, with about 11,000 files, keeping the names saves nothing that can be seen. Over the newest 200 merges to `main`, 88 of which cite a number, both forms found the same records in every merge. The median was 58 ms when every name is listed and 62 ms with the kept names, the 95th percentile 125 ms and 116 ms, and the most 176 ms and 179 ms, with a load average of 36 to 42. The gain is for a repository that grows.

The kept file was 36 KB in both made repositories and 94 KB for this one. It grows with the number of numbered documents, and a later check costs more the more files differ between its commit and the kept one. The time in an installed hook is not measured.

## Alternatives rejected

- **Accept a record automatically when its code merges.** A record often merges with the first of several steps, and the status would then claim more than the code does.
- **Ask the relation web's store for the path of a number.** It follows the files of the working tree, and a kept check is about a commit that the checkout may have left.
- **Look only in the folders that hold decisions.** The folders differ between repositories, and a record in a new folder would be missed without a word.
- **Refuse the push or the merge.** A cited number does not prove that the decision is complete, so a refusal would stop correct work.
- **Name every `proposed` record a branch changes.** In the replay 64 of 211 had no code that belongs to them.
- **List every merged record that says `proposed` in `lervo knowledge decisions`.** Each run would read all records again, so its cost would grow with the history. Searching the `Status:` lines gives the same list when someone wants it.
- **Read a `proposed` record as if it were accepted.** A real proposal would then change what other documents say.

## Consequences

- A record that says what is missing stays `proposed` until someone edits it. Nothing names it again.
- Not covered: a push or merge outside a provider session; a branch merged without being checked out in the session's folder; a record that is neither cited nor names a changed path; a cited record whose file name does not hold its number; and a cited record that only another branch holds.
- The heads that a turn pushed are not checked at its `Stop` when Lervo's `pre-push` hook did not run, as with `--no-verify` or a hook the user owns; when the push ran in a checkout other than the session's; when another turn's end in the same checkout claimed the marker first; or when the start of the turn is unknown. The check before the push still runs. The marker is written before the push is sent, so a refused push is checked too.
- A check kept in a checkout other than the session's waits for the next push, merge, or `Stop` there, or for the command.
- A kept check reads the records as the pushed commit holds them. A status settled in a later commit of the same turn can be named once more.
- A branch and the default branch that merged each other have more than one merge base. Git compares with one of them, so a change that is already on the default branch can count as the branch's own and name a record once more than needed.
- When Git's log does not say where the default branch stood, the `Stop` says once, with `decision_status_unreadable`, that the answer is unknown. This happens where the log is turned off or emptied, at the push that creates the default branch on the remote, and at the first push of a fresh clone where Git cannot read the commit before its log's oldest entry.
- Git's log and the hook write whole seconds. This matters for a head that reached the default branch in a merge commit: a fetch in the second of its push counts as part of it. The comparison starts at the commit the two parted at, so it names another record only when the branch had taken that fetch too.
- An earlier head of the turn counts as taken only when the default branch holds that commit. When the server squashed or rebased it, and the next push of the same turn leaves the old commit out, nothing names its record.
- An earlier head is judged by the records of the newest head of its branch. A record that the newest head does not hold is not named.
- Only Git's own difference is read, so an uncommitted status edit does not count.

## Verification

- `packages/repository-knowledge/test/decision-status-notice.test.ts`: the two signals, the note after the status, and the words.
- `packages/repository-knowledge-runtime/test/decision-landing-change.test.ts`: what counts as added, with deleted files, later merges, merges both ways, uncommitted files, and unrelated histories; and the kept names, which match a whole listing after records are added, moved, deleted, and brought back, and are listed again when they do not read.
- `apps/cli/test/decision-names-file.test.ts`: one file for all worktrees, a write that fails and says so, and a kept file that does not read.
- `apps/cli/test/decision-status-checkout.test.ts`: the push, the merge, the settled header, what could not be read, a check that ran out of time, and what is kept, made again at `Stop` and by the command, forgotten, and dropped past the limit; a file that holds no check; a project without Git; and what the command shows.
- `apps/cli/test/decision-status-pushed-heads.test.ts`: the heads a turn pushed, to another branch and to the default branch itself, once and several times; a head that was merged, settled, or replaced before the next push; what someone else merged in the same second; a fresh clone; and a log that does not say.
