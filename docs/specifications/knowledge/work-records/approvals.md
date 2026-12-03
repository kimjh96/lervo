# Which approvals count

Status: `active`
As of: 2026-12-03

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). A reviewed result closes only when no review of it is open and every reviewer's last word approves its commit. This page says when an approval approves a commit.

## The rule

An approval approves a commit when it names that commit, or names a commit that the result's merge commit merged in. An approval of another commit, such as one from before a fix, does not count.

An approval that names no commit approves only the result it speaks of: the result present when it was said, or, when the work had none, the first one given after it. The ledger counts the results each record was given (`resultsGiven`) and keeps, for each verdict, the number of the result it speaks of (`resultOfVerdict`). Both are rebuilt from the stored events on every read, so order decides, never a clock. A result given after that one, such as a fix after a send-back, needs a new verdict. A result that closes at once, the owner's or one given to oneself, is judged as the next result before it is recorded. As before, `lervo work done --approve` needs `--commit` when the reviewed result has a commit, and a reviewer that approves before any result may leave it out; such an approval speaks of the next result only.

Git says what a merge merged in. The CLI reads the parents after the first of each result's merge commit at the turn end, at `lervo work done`, and for the call, and passes them to the rules as `landed`. Nothing new is stored. A commit Git cannot read lands nothing, so the rule stays as strict as without it.

## What the requester's call says

The call names every approval that does not name the result's commit: "Orin approved without naming a commit", "Orin approved <commit>, which it lands", or "Orin approved <commit>". A result that still does not close says which review it waits for, so the requester sends it back, asks for that review again, or drops it. `work_result_unapproved` names work whose result its own reviews have not approved under this rule.

## Why (pli_a5c467f2)

Before 0.81.1 only an approval naming the result's commit itself counted. A reviewer may end a review before the work has a commit, which the CLI accepts without `--commit`, and workers give the merge commit that landed the approved one. Neither ever matched, so such a result could not close. It sat with its requester, the turn end skipped it without a word, and each later turn for the owner's words showed it again. Nine of Yuna's results waited this way from 04:12Z on 2026-12-03.

Yuna dropped all nine at 10:42Z, before this fix shipped. A normal turn end replayed on the ledger as it stood just before then closes seven of them: five whose approval named no commit and spoke of their only result, and two whose merge landed the approved commit. Two stay open as the rule says, because a reviewer approved a commit before a later fix, and the call now names that review.
