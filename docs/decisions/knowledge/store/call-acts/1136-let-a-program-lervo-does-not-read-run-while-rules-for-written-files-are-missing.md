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
