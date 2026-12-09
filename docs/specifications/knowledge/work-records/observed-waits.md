# What a record waits for

Part of [work records](../work-records.md) ([ADR-0737](../../../decisions/coordination/work-records/0737-judge-work-records-by-what-they-wait-for.md)). Rule 2, the calls, and the owner's list read one answer for each open record: what it waits for. The rules derive it (`recordWait` in `work-record-wait-of.ts`) from the ledger and, where the CLI read it, from Git. Nobody declares it except with `lervo work wait`.

## The waits

The first wait that holds, in this order:

1. **`owner`**: the record waits for the owner's answer, or the owner stopped it.
2. **`record`**: work under it, a review of that work, or a record in its `after` list is open. A result under it that waits for an `approval` counts too, since its holder must act on it.
3. **`review`**: its result has an open review.
4. **`handed`**: a wait the agent handed holds ([waits](waits.md#a-wait-the-agent-hands-lervo)).
5. **`approval`**: it has a result, with or without a commit, that its reviews do not approve, and none of them is open. A closed review cannot be sent back (`work_ended`), so its holder opens a new one with `lervo work assign --to <reviewer> --reviews <item-id>`. Then the wait is `review`. A reviewer whose problem closed with its review may instead approve there a commit main holds ([ADR-0771](../../../decisions/coordination/work-records/0771-close-orphaned-work-on-the-approved-commit-main-holds.md) decision 3).
6. **`landing`**: its result names a commit its reviews approve, and the default branch does not hold it. Without a Git reading, no record has this wait.

## Rule 2

A turn end on a record that waits for an `approval`, for a `landing`, or, for its worker, for a `record`, is not judged by rule 2. The record stays with its holder, and `again` does not change. A record that waits for nothing is judged as before. A merge hold is not a record: the release merge window ([ADR-0725](../../../decisions/operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 3) holds merges. The record that merges runs `lervo work wait --for <release record>`.

## What a holder was shown

`plan.work.shown` keeps, for each open record, the revision and wait its holder was last shown. Its payload is `itemId`, `revision`, `agentId`, `workspaceId`, and `wait`: one of the six, or null. A turn end writes it for each record it was shown that its agent holds, only when the pair differs from the last one written. A result that its holder was shown as it is now is not unseen because a later turn, such as one for the owner's words, was shown nothing. A change of its revision or wait makes it unseen, and its holder is called.

## Landing

At each look, the core asks Git which commits of open results the default branch holds: `merge-base --is-ancestor` against `refs/heads/main` and `refs/remotes/origin/main` (`onDefaultBranch` in `work-landed.ts`). It runs no fetch, so a merge made on the forge is seen after some fetch. A commit Git cannot read is not on it.

- **The owner holds the result**, its commit is on the default branch, and its reviews approve it: the result closes with cause `landed`, and whoever waits for it is called.
- **An agent holds it**, and was last shown it with the `landing` wait at this revision: the agent is called once, with cause `ready`. It judges the done-when itself and takes the result or sends it back.
- A result without a commit, and one the owner stopped, never close this way.
- **Its reviews do not approve it**, and no review of it is open: each reviewer whose word holds it is given a review of what landed, once per record, landed commit, and reviewer (`reviewWhatLanded` in `work-record-landed-review.ts`). A reviewer that approved another commit reviews the range from that commit to the landed head; one whose problem held reviews the landed head. For a merge commit the landed head is the head Git says it merged in, and otherwise the commit itself. The review is the worker's, as if it asked for it, so its verdict reaches the worker and an approval of the landed head lets the result close. When no reviewer can be given such a review, because only the worker's own word, the word of a reviewer that is gone, or the owner's word holds it, the worker is given its own record asking it to find another reviewer, once per record and landed commit, since only another reviewer's approval answers those words. A later look starts neither again.

Before this, a look skipped such a result and called nobody (pli_78809554). On 2026-12-08 #1465 landed its head `2427e04ac` with `b952d3ae4` while Bora's approval named `655957752`. Only its worker noticed and asked for the reviews again. On the ledger as it stood at 08:34Z, the first look with this rule starts four such reviews: three for Bora and one for Orin.

A look counts an approval as [which approvals count](approvals.md#what-a-merge-lands-pli_9d2c82ed) says, with the approved commits of the results it judges, so an approval of a rebased copy or of a later commit the default branch holds that carries the result starts no review (pli_7b9dc1e7). On 2026-12-08 #1514 landed Orin's approved `13126c77b`, the child of the result `f4b5c5bb0`, and a look gave Orin a review of `13126c77b..f4b5c5bb0`.

A result without a commit has nothing to land, so a record with no result commit lands by the heads its agent pushed ([ADR-0789](../../../decisions/coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md)). Lervo's `pre-push` hook names each head a push sends ([knowledge delivery](../knowledge-store/delivery.md#lervo-git-hooks)). A whole or held turn end keeps those heads with the record the turn was for, or the record a review turn reviews, while that record is open, its agent's, and without a result commit, as `plan.work.pushed`, at most 8 per record. A look asks Git about them with the result commits. When the default branch holds one, and the record is still open, not stopped, and its worker's move, the worker is called once, and a `plan.work.pushed` names that head with the call's revision and clears the record's heads. That call names the push and asks for `lervo work done <item-id> --commit <commit> --branch main` when the push carried this work and the done-when is met. How the merge happened, through `gh pr merge`, the web interface, `gh api`, or an auto-merge, does not matter. A squash or rebase merge puts other commits on the default branch, so it is not seen.

## The owner's list

An `approval` or `landing` wait whose record has not changed for 24 hours is in the owner's list as `waiting_too_long`, and its `code` names the wait. To see a `landing` wait, the owner's report asks Git, as in Landing, about the commits of open results unchanged for 24 hours only (`staleResultCommits` in `work-attention.ts`). Without that reading, no record has the `landing` wait, so none is listed for it. The instruction for a `landing` wait says that the default branch has not held the approved commit, and that a merge on the forge shows only after a fetch.

## Tests

`packages/repository-knowledge/test/work-record-wait-of.test.ts` replays the cases of 2026-12-06: an uncovered result has the `approval` wait, a new review ends it, and returning the closed review is refused. A turn for the owner's words no longer shows it again (`pli_c9fdfb64`). `plan.work.shown` is written once per pair. A turn end on a record that waits for its approval is not judged. A merge record that waits `--for` the release record is not judged and is called when the release ends, while a plain record still climbs. An owner-held result closes when its approved commit lands, and one without a commit or that the owner stopped does not. An agent that holds a landed result is called once. `packages/repository-knowledge/test/work-record-landed-review.test.ts` replays #1465: the reviewer gets one review of what landed, its approval of the landed head ends the wait, nothing starts while a review is open, and when only the worker's own word or a gone reviewer's word holds the result, the worker is asked once to find another reviewer. `packages/repository-knowledge/test/work-record-pushed.test.ts` lands a record by a pushed head after a web or `gh api` merge and calls its worker once; `apps/cli/test/work-pushed-marker.test.ts` covers the marker and the turn end that keeps its heads, and `apps/cli/test/work-pushed-call.test.ts` the call that names the push. `packages/repository-knowledge/test/work-record-owner.test.ts` lists a landing wait unchanged for a day only with a Git reading that lacks its commit, and an approval wait with its code. `apps/cli/test/work-attention.test.ts` asks Git only of results unchanged for a day and gives the landing instruction. `apps/cli/test/work-landed.test.ts` covers `onDefaultBranch`, and `apps/cli/test/work-command.test.ts` covers `lervo work wait --for`.
