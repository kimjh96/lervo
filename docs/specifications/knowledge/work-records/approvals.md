# Which approvals count

Status: `active`
As of: 2026-12-05

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). A reviewed result closes only when no review of it is open and every reviewer's last word approves its commit. This page says when an approval approves a commit.

## The rule

An approval approves a commit when it names that commit, or names a commit that the result's merge commit lands unchanged. An approval of another commit, such as one from before a fix, does not count.

An approval that names no commit approves only the result it speaks of: the result present when it was said, or, when the work had none, the first one given after it. The ledger counts the results each record was given (`resultsGiven`) and keeps, for each verdict, the number of the result it speaks of (`resultOfVerdict`). Both are rebuilt from the stored events on every read, so order decides, never a clock. A result given after that one, such as a fix after a send-back, needs a new verdict. A result that closes at once, the owner's or one given to oneself, is judged as the next result before it is recorded. As before, `lervo work done --approve` needs `--commit` when the reviewed result has a commit, and a reviewer that approves before any result may leave it out; such an approval speaks of the next result only.

## What a merge lands (pli_9d2c82ed)

Git says what a merge lands. The CLI's Git port (`apps/cli/src/work-landed.ts`) reads it at the turn end, at `lervo work done`, and for the call, and passes the rules only the answer, as `landed`. At `lervo work done` it reads the commit named with `--commit`, the result the record already holds, and the results under the record. A requester that takes the result it holds names no commit, so before pli_1366198f its result's merge was never read and the take was refused, while the turn end accepted the same result. The rules never run Git. Nothing new is stored.

- **The landing merge.** A result's merge commit with two parents lands its second parent, the head it merged in, when `git show --remerge-diff` (Git 2.36 or later) lists no file. That means its result is Git's own merge of its parents. A merge with a conflict resolved by hand, or a change added during the merge, lands nothing.
- **Merges behind the head.** From that head, the CLI follows first parents back through each merge whose other parent the target branch already held (the landing merge's first parent has it in its history), and whose remerge-diff lists no file. Each such merge only took in the target's work, so it carries its first parent unchanged, and the merge lands that parent too. The walk stops at the first commit with one parent, and follows at most 32 merges.
- **What stops the walk.** Each merge that stops it is a miss with a code: `merge_resolved_by_hand` (its result differs from Git's own merge), `merge_brings_other_work` (it merged in commits the target branch did not hold), `merge_octopus` (more than two parents, which `--remerge-diff` cannot merge again), `merge_unreadable` (Git could not read or merge it again: an older Git, a missing object, or a 20-second timeout), and `merge_chain_too_long`. A miss never counts as landed (rule_71ba2fb3). When `lervo work done` is refused with `work_not_approved` or `work_result_unapproved`, its text adds one line per miss with the merge and its code, and the JSON error lists them as `merges`. Each refusal names only the misses of the commits it judged: `work_not_approved` those of the commit given, or of the held result a requester takes, and `work_result_unapproved` those of the results under the record (pli_9b0f6c60). The call adds the same lines to a result that stays open.
- **A commit Git cannot read** as a commit lands nothing and makes no miss, as before, so the rule stays as strict as without it.
- **A rebased copy (pli_2bf49ea0).** A landing merge with two parents also lands an approved commit, named by an approval on the record or on a record under it, whose own change has exactly the lines the merge adds to its first parent. Its own change runs from its merge base with that first parent. The CLI compares `git diff --binary --no-renames -U0` of both and leaves out only the hunks' line numbers and the blobs' IDs, which a rebase moves; one line more, fewer, or different, a whitespace change, or a different binary leaves it uncounted. On 2026-12-05 #1178 was approved at its head, rebased onto `main`, and landed as `dad0e8927` with new hashes, so its approval needed a second review record (pli_245c3b54).

So a pull request approved at its head, which then takes `main` once or more by Git's own merges and lands by a merge commit, closes with that merge commit. If one of those merges resolved a conflict by hand, the approval no longer covers what landed, and the reviewer approves the new head.

## What the requester's call says

The call names every approval that does not name the result's commit: "Orin approved without naming a commit", "Orin approved <commit>, which it lands", or "Orin approved <commit>". A result that stays open also gets a line for each merge Git did not count, as above. A result that still does not close names each word that holds it, by its reviewer: a review with no verdict yet, a problem that stays until that reviewer approves, an approval of another commit or an earlier result, a word on the agent's own work, or the word of a reviewer that is gone. A problem in a review that was handed on names both the reviewer that said it and the agent the review is with now, so the requester asks that reviewer, sends the result back, or drops it. `lervo work done` refused with `work_not_approved` or `work_result_unapproved` adds the same lines, and its JSON error lists them as `holding` (pli_b62c4560). On 2026-12-07 Mira's take of #1386's result was refused naming only review `pli_f44bb05a`, whose holder Bora had approved the landed head; the problem that held it was Orin's, said before Orin handed the review on. `work_result_unapproved` names work whose result its own reviews have not approved under this rule.

## Why (pli_a5c467f2)

Before 0.81.1 only an approval naming the result's commit itself counted. A reviewer may end a review before the work has a commit, which the CLI accepts without `--commit`, and workers give the merge commit that landed the approved one. Neither ever matched, so such a result could not close. It sat with its requester, the turn end skipped it without a word, and each later turn for the owner's words showed it again. Nine of Yuna's results waited this way from 04:12Z on 2026-12-03.

Yuna dropped all nine at 10:42Z, before this fix shipped. A normal turn end replayed on the ledger as it stood just before then closes seven of them: five whose approval named no commit and spoke of their only result, and two whose merge landed the approved commit. Two stay open as the rule says, because a reviewer approved a commit before a later fix, and the call now names that review.

## Why (pli_9d2c82ed)

Until this change, a merge commit landed only its own parents after the first. A pull request approved at its head often takes `main` before it lands, so the merge commit's parent is that update merge, not the approved head. On 2026-12-04 Bora approved #1112 at `ab9c1c957`. The branch then merged `main` twice (`125595dbf`, `95d3c9078`), and `016a4a1cb` landed it. `lervo work done --commit 016a4a1cb` was refused with `work_not_approved`, even though both update merges were Git's own merges of `main`. #1039 and #1109 hit the same refusal; #1109 closed only by naming the approved commit instead of the one that landed.

From 0.81.1 to this change, a landing merge also counted when it was not Git's own merge. A hand-resolved landing merge now lands nothing, so an approval never covers a change nobody reviewed.
