# ADR-0990: Name a decision that still says proposed when its code merges

Status: `accepted`
Decision date: 2026-12-26
Related: [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md), [ADR-0716](../freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [ADR-0930](0930-compare-each-new-decision-record-with-the-older-ones.md)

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

The branch is what `HEAD` adds since it left the default branch. The check reads that difference, the file names of the cited numbers, and the records the branch edits or cites. Its cost follows the change, not the number of records.

`packages/repository-knowledge/src/decision-status-notice.ts` owns which records are named and the words. `packages/repository-knowledge-runtime/src/decision-landing-change.ts` reads the branch. `apps/cli/src/decision-status-checkout.ts` connects them to the provider hook, the `Stop`, and the command, and `apps/cli/src/decision-status-unfinished.ts` keeps the unfinished checks. `apps/cli/src/decision-status-text.ts` owns the words about them.

## States, privacy, and failure meaning

- `decision_left_proposed` marks the message. It names record paths and code paths of the checkout.
- `decision_status_timeout` means that the check did not finish in its time, and `decision_status_unreadable` that it failed, with Git's or the file system's reason. The code comes first. In both cases whether a record was left proposed is unknown.
- A kept check is one file in `lervo/decision-status-unfinished/` under the checkout's Git directory, named by the commit it is about. It holds the time, the code, the reason, the two commits, and whether a `Stop` already said that it failed again. It is not repository content, records no event, and never leaves the host. It is removed once a check of that commit finishes. A checkout keeps the newest 20, and the message that drops an older one names its commit and code. When the file cannot be written, the message says so.

## Evidence

The rule was replayed over the 1,160 merges to `main` from 2026-12-04 to 2026-12-26. A merge that changed a `proposed` record happened 211 times, and 208 of those records did not say what was missing. The rule names 147 of these 211: 126 by a cited number and 92 by a named path, some by both. The others were mostly edits of header lines. It would have named 73 of the 81 records. Of the other eight, four merged before the replayed period and four are named by neither signal.

Reading the branch for each of the newest 200 merges, one run each in a clone on one Mac with a load average of 17 to 19, took a median of 73 ms, 129 ms at the 95th percentile, and 466 ms at most. None passed the 500 ms limit. An earlier form that ran one more Git process passed the limit in 78 of 400 merges while the load was higher, so a busy Mac can reach it, and a kept check then finishes later. The time in an installed hook and the time added to a `Stop` are not measured.

## Alternatives rejected

- **Accept a record automatically when its code merges.** A record often merges with the first of several steps, and the status would then claim more than the code does.
- **Refuse the push or the merge.** A cited number does not prove that the decision is complete, so a refusal would stop correct work.
- **Name every `proposed` record a branch changes.** In the replay 64 of 211 had no code that belongs to them.
- **List every merged record that says `proposed` in `lervo knowledge decisions`.** Each run would read all records again, so its cost would grow with the history. Searching the `Status:` lines gives the same list when someone wants it.
- **Read a `proposed` record as if it were accepted.** A real proposal would then change what other documents say.

## Consequences

- A record that says what is missing stays `proposed` until someone edits it. Nothing names it again.
- Not covered: a push or merge outside a provider session; a branch merged without being checked out in the session's folder; a record that is neither cited nor names a changed path; a cited record whose file name does not hold its number; and a commit and push in one command, which is checked at the next push or merge. A check kept in a checkout other than the session's waits for the next push, merge, or `Stop` there, or for the command.
- A kept check reads the records as the pushed commit holds them. A status settled in a later commit of the same turn can be named once more.
- A branch and the default branch that merged each other have more than one merge base. Git compares with one of them, so a change that is already on the default branch can count as the branch's own and name a record once more than needed.
- Only Git's own difference is read, so an uncommitted status edit does not count.

## Verification

- `packages/repository-knowledge/test/decision-status-notice.test.ts`: the two signals, the note after the status, and the words.
- `packages/repository-knowledge-runtime/test/decision-landing-change.test.ts`: what counts as added, with deleted files, later merges, merges both ways, uncommitted files, and unrelated histories.
- `apps/cli/test/decision-status-checkout.test.ts`: the push, the merge, the settled header, what could not be read, a check that ran out of time, and what is kept, made again at `Stop` and by the command, forgotten, and dropped past the limit.
