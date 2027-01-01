# ADR-1026: Count a reviewer's approval of a commit wherever it was said

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (which verdict closes a result), [ADR-0737](../0737-judge-work-records-by-what-they-wait-for.md) (which landed results start a review), [ADR-0771](../0771-close-orphaned-work-on-the-approved-commit-main-holds.md) (decision 3, what ends a reviewer's problem), [approvals](../../../../specifications/knowledge/work-records/approvals.md)
Amended by: [ADR-1176](1176-take-a-result-whose-first-approved-part-had-landed-before-the-rest.md) (what an approval of an earlier part does)
Related: [ADR-0826](../0826-keep-the-work-ledger-fold-as-rows-read-by-key.md) (the ledger's kept maps), pli_46e2931a93bcd26498ae1cdb

## Context

A result closed only when each reviewer's last word on that record's own reviews approved its commit. A pull request often carries several works, and its reviewer judges the head once, in the review of one of them or in a review record that names no work. When it lands, a look finds that the other works' reviews approved older commits and gives the same reviewer a review of the head it already approved.

On 2026-12-27 Bora had approved `32c5d7e84` in `pli_11bb172e`, a review of other work. The merge `5efdd1f5e` landed that head, and the look at 03:24Z gave Bora `pli_f43a6ba2` for the same head, because Bora's word on that work named `b85a30916`.

This repository's ledger from 2026-12-08 to 2026-12-27 holds 60 such reviews of landed work. In 26 of them the reviewer's latest verdict on that head or merge, said before the review started, was an approval.

Cause: `unapprovedWords` read only the verdicts said on the record's own reviews, and only the last one of each reviewer.

## Decision

A reviewer's word on a work holds its result no longer when that reviewer approved the result's commit, or a commit the result lands, on any record, and has found no problem since.

- **Which approvals.** The approval names the commit. It may stand on a review of another work, on a record that names no work it reviews, or on this work's own review before an approval of some other commit. An approval of another commit takes nothing back.
- **Which problems end it.** A problem the same agent says at the same time or later, on any review of this work whatever commit it names, or on any record about one of those commits.
- **What does not count.** An approval without a commit said elsewhere, one on a review that was dropped, and one of the agent's own work. A problem on a dropped review still counts, as before.
- **Who it speaks for.** Only a reviewer that already has a word on the work. An approval elsewhere adds no reviewer, answers no other reviewer's word, and never lets a worker's own word close its work. A review still open still holds the result.
- **The same rule everywhere.** The closing gate, a look that starts reviews of landed work, and the problem a list shows all ask `standingApproval` in `work-record-verdicts.ts`.
- **It is shown.** The requester's call names the approval and the record it was said on: "Bora approved <commit> in <item ID>, which it lands".

The ledger keeps each verdict's place by the commit it named (`verdictsNaming`), folded and kept as rows like its other maps. A read costs the verdicts on the commits it asks about, never every record. No event or stored field is new.

## Consequences

The same 60 reviews were replayed, each on the ledger as it stood just before it started, with the landed head taken from the review's own text. Under this rule 24 would not have started, and in 22 of those nothing else held the result; in the other 2 another reviewer's word still held it. Of the 26 above, 2 still start, because the reviewer found a problem on that work after approving the head (`pli_7ca1869a`, `pli_f75de134`). The other 34 had no such approval and still start. The replay ran from source on stored events. The installed CLI has not been measured.

## Limits

- An approval elsewhere counts only when it names the result's commit or one Git says it lands. A commit approved elsewhere that merely carries the result is not looked for, because Git is asked only about commits approved on the record and under it.
- A problem said on another record does not stop a result that a reviewer's last word on this work approves. That was so before.
- A verdict is compared by its time, as each reviewer's last word already was. At the same time, the problem wins.
