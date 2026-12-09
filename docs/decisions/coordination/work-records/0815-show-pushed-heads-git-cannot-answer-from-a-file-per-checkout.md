# ADR-0815: Show pushed heads Git cannot answer, from a file per checkout

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0795](0795-keep-only-pushes-that-reached-the-remote-and-call-each-landing-once.md) (section 7)
Related: [operating attention](../../../specifications/execution/operating-attention/report-contract.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#lervo-git-hooks), `pli_5ae45fae`, `pli_f8ff90b8`

## Context

When Git cannot say whether a pushed head reached its remote, a turn's end keeps and releases nothing, and the next end asks again (ADR-0795, section 1). Repeated silently, that is a check Lervo did not finish passing as quiet (`rule_71ba2fb394f82b0827829cd2`), so ADR-0795 section 7 had each end note the checkout for the attention report.

Its first form kept every checkout of a repository in one private JSON file, which each end read, changed, and wrote back without a lock. Turn ends of different agents are not serialized with each other, and Git runs out of time in many checkouts at once when the host is loaded. Orin's review showed the loss: two ends in different checkouts noting at once lost one entry in 50 of 50 runs, and an end getting its answer while another checkout stayed unanswered erased the attention in 33 of 50.

## Decision

Each checkout has a private file of its own in the repository's Lervo state, `.lervo/state/knowledge/pushed-heads-unanswered/<sha256 of the checkout's path>.json`, holding the checkout's path, when it was first unanswered, when last, and how many distinct heads it could not check.

- **An end writes or removes only its own file.** An end that Git could not answer writes it, atomically, keeping the first time it holds; the first end that gets Git's answer removes it. Ends in two checkouts never write the same file, so neither can undo the other.
- **The report reads the directory.** It reads the latest 32 files by modification time, skips a file that does not read and a checkout that no longer exists, and only reads.
- **The writer bounds it.** After writing its own file, an end removes the files of checkouts that no longer exist and the oldest past the latest 32, never its own.
- **The path stays private.** The file is owner-only state; the report shows only counts and times.
- **Claim and note go together.** The turn's end claims its pushed heads and notes Git's answer in one step, so every claim is noted. A note that cannot be written leaves the claim as it is, and the next end notes again.

While any file is left, the attention report shows `pushed_heads_unanswered`, observed and not blocking, with the number of checkouts and heads and the first time. It is for the agent's turn ends to clear, and no one has to act: the next end that Git answers clears it. It is shown from the first unanswered end, with no waiting time, because nothing is kept while Git does not answer.

## Rejected alternatives

- **One shared file under a lock.** A lock a stopped end leaves must be broken after a guessed time, and every end in the repository would wait on it; a file per checkout has no shared write to guard.
- **Retry the shared write until it holds.** A read, change, and write has no way to see that another end wrote between, so a retry cannot tell when it lost an entry.
- **Show unanswered lines only after a waiting time.** Any length is a guess, and nothing is kept meanwhile, so the report shows the first unanswered end.

## Consequences

- A checkout whose pushed heads Git cannot answer for is visible in the attention report until an end there gets the answer, whatever other checkouts do at the same time.
- Each unanswered end writes one file and lists the directory once.

## Limits

- **A line Git never answers.** The checkout stays in the attention report, and every end there asks Git again. Lervo does not drop the lines after any time, because they may name the push a record waits for; the report is how an agent learns the checkout's Git cannot answer.
- **More than 32 unanswered checkouts.** The report shows the latest 32, and the next end that writes removes the older files; an older checkout is shown again at its next unanswered end.
- **A checkout removed while unanswered.** Its file stays until the next end that writes in the repository removes it, and the report does not show it meanwhile.

## Verification

- `apps/cli/test/pushed-heads-unanswered.test.ts`: an unanswered end shows `pushed_heads_unanswered` from the first time with the heads it could not check, and the end that gets Git's answer removes its file; checkouts are counted apart; the report shows no path, and nothing is written when nothing is unanswered; in 50 runs each, ends in two checkouts noting at once keep both, and an end getting its answer while another stays unanswered keeps the other; a removed checkout is not shown, and the next end elsewhere removes its file; of 33 checkouts the latest 32 stay and the oldest goes; of 33 files an end could not prune, the report reads the latest 32; claiming notes what Git could not check and removes it once Git answers, notes nothing outside Git, and returns the claim when the note cannot be written.

## Rollout

With ADR-0795 sections 6 and 7, in the same pull request, reviewed by Orin, as a `patch` CLI change. The one-file form never shipped, so nothing reads or migrates it.
