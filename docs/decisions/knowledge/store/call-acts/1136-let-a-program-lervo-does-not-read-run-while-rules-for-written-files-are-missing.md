# ADR-1136: Let a program Lervo does not read run while rules for written files are missing

Status: `accepted`
Decision date: 2026-12-30
Supersedes: [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md) (the hold before a program Lervo does not read, and the looks it added)
Amends: [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Related: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md), [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md), [ADR-1054](1054-give-an-emptied-context-the-rules-for-the-files-the-session-last-wrote.md)

## Context

ADR-1067 held a program Lervo does not read until the session had the rules for the files its earlier commands wrote. It accepted a slower tool hook for that, within limits. One of them: the hold is reverted in the next release when the first whole day after the installation shows 300 ms or more at p95, even when the day would have reached it without the hold.

That day was 2026-12-29 (UTC). The hook's server worked on 68,982 tool calls, over all repositories together. The histograms of the day are complete, in 32 files.

| Measure | Before, 7 days to 2026-12-27 | 2026-12-29        | Limit of the first day |
| ------- | ---------------------------- | ----------------- | ---------------------- |
| p50     | at most 60 ms                | 70 to 80 ms       | 100 ms                 |
| p95     | at most 270 ms               | **300 to 350 ms** | 300 ms                 |

The p95 passed the limit. How much of it the hold caused is unknown: the day was busy, and it had other changes in it.

What the hold cost and what it gave was counted again over the first day without it (2026-12-30T14:42Z, 24 hours), beside the day with it:

| Count                                                                   | lervo, with | without     | axli, with  | without   |
| ----------------------------------------------------------------------- | ----------- | ----------- | ----------- | --------- |
| Calls held for written files                                            | 41          | 0           | 227         | 0         |
| Such holds in the first calls after a compaction, over compactions      | 62 of 202   | 0 of 213    | 396 of 311  | 0 of 256  |
| Commit and rule pairs without the full text, where the writer was found | 1 of 4,123  | 13 of 4,085 | 10 of 2,753 | 37 of 723 |

For 119 more commits of axli without the hold the writer was not found, so 642 pairs are unknown. In sessions that worked on both days, the first request after a compaction did not shrink: it grew by 8,023 tokens (4,964 to 10,924), of which the summary was 7,859 and the rules for written files -265. So the hold stays out, and ADR-1196 closes the gap it leaves without one.

The first whole day after the release that took it back was 2026-12-31 (UTC, 65,557 tool calls, 15 files, complete). That day was busier: 60% of its calls came at a load above 4 per core, 40% on 2026-12-29. So the two days are set side by side by load, for calls with no other hook beside them:

| Load per core | Over 200 ms, 2026-12-29 | p95        | Over 200 ms, 2026-12-31 | p95        |
| ------------- | ----------------------- | ---------- | ----------------------- | ---------- |
| 1 to 2        | 5.7%                    | 200 to 210 | 2.0%                    | 140 to 150 |
| 2 to 3        | 9.8%                    | 250 to 260 | 3.2%                    | 170 to 180 |
| 3 to 4        | 13.4%                   | 300 to 350 | 6.9%                    | 230 to 240 |
| Above 4       | 25.9%                   | 450 to 500 | 23.1%                   | 450 to 500 |

Over all calls the p95 did not fall: 550 to 600 ms against 500 to 550. How much of the change in each row is this decision's is unknown, because other releases came between the two days. Most of what is still slow is not in this hook: of 5,243 runs over 200 ms, 2,890 waited in the claim of a path (`pli_a7d83800`).

## Decision

The hold before a program Lervo does not read is taken back, and with it what it added:

- **Such a program runs.** The rules for the files earlier commands wrote come as context, as ADR-0886 decided, and never as a denial.
- **It looks like any other call does.** A look waits for the 10 seconds, and runs only while a rule for editing any file is awaited, or when ADR-0886, ADR-0908, or ADR-1074 asks for one.
- **Another checkout is looked at only when a commit ran there** (ADR-0936), not when a program did.

What holds a commit stays as it is: `git commit` is held until the session has the rules for every changed file (ADR-0886, ADR-0936).

## Consequences

- A script, a landing program, or a wait that commits can again do so before the session has the full text of a rule for its files. ADR-1067 counted 53 of 4,040 pairs of a commit and a rule on one installed day in one project, and 366 of 4,545 pairs unknown in the other. `pli_137b259bd577e3cd3cb48d1a` takes these commits up. It ends when an installed day has none of them and the hook takes no longer than after this decision.
- What the hold cost is still to be measured. The first whole UTC day after this is installed is compared with 2026-12-29, between hours of the same load. When the time does not fall, the cause of the slower hook is elsewhere, and `pli_a7d838000bf81693712ef7fd` goes on from there.
- The 200 ms target at p95 was missed before the hold. Taking the hold back does not claim to meet it.

## Verification

- `apps/cli/test/terminal-knowledge-delivery.test.ts`: through the hooks, a script after a shell write runs, a later call brings the rule for the written file as context, and `git commit` is held for it.
- `apps/cli/test/terminal-shell-writes.test.ts`: a program is not looked for before the interval, nor for a rule that names only some paths, and what a look finds never holds it.
