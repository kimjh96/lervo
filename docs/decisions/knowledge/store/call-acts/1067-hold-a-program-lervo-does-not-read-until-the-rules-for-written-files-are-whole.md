# ADR-1067: Hold a program Lervo does not read until the rules for written files are whole

Status: `superseded`
Decision date: 2026-12-28
Superseded by: [ADR-1136](1136-let-a-program-lervo-does-not-read-run-while-rules-for-written-files-are-missing.md) (the first whole installed day passed the p95 limit below, so the hold and its looks are taken back)
Amends: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (a command that may commit is held for the files earlier commands wrote, and looks for them at once), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Amends: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md) (after a context is emptied, the first command that may commit is held)
Amends: [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md) (another checkout is looked at when a program ran there, not only when a commit did)
Amends: [ADR-1054](1054-give-an-emptied-context-the-rules-for-the-files-the-session-last-wrote.md) (a command that may commit is held for the remembered files too)
Related: [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md), [ADR-1056](1056-look-at-a-checkout-through-lervos-own-copy-of-its-index.md)

## Context

ADR-0886 holds a commit until the session holds the rules for every changed file. It knows a commit by `git commit` in the command. A script, a landing program, or a wait that runs one commits just as well, and Lervo sees only a program it does not read. That program received the rules for written files as context, a few whole rules at each call, and ran.

One installed day (2026-12-27T03:45:20Z to 2026-12-28T03:45:20Z, CLI 0.106.6 to 0.108.0) shows it. Commits were counted as pairs of a commit and a rule that governs one of its files. In the second of two projects, 53 of 4,040 pairs, in 16 commits, had no full text because the answer had no room for it. All 53 are in commits no `git commit` call of a transcript matches. In the `lervo` project none is known, and 366 of 4,545 pairs are unknown.

Of the 53 pairs, 24 were left out only at a read, which names a rule by its ID; 14 only as a count beside a written file; 9 at both; and 6 at a held call that was not repeated to the end. Two causes stand behind them:

- **The program that commits was not held.** In one commit 14 rules were still to come when the call that started the landing script ran. Three of them governed a file of the commit, and their text arrived 3 seconds after it.
- **No look came in time.** A possible write is looked for after 10 seconds, and only while a rule for editing any file is awaited. A rule for editing some paths, named by its ID at a read, never came back through a look once the others were held.

## Decision

A command that runs a program Lervo does not read may commit. For the files the session's earlier commands wrote, it is treated as a commit is.

- **It looks at once.** When an earlier command may have written, the look does not wait for the 10 seconds. It runs while any rule for editing is awaited, whichever paths the rule names. After a look that failed, the next waits for the interval.
- **It is held until those rules are whole.** The rules for the files found take the room a held call has, before the call's own rules. The answer says that the call did not run and why. Each repeat brings the next rules, and the call runs once the session holds them all.
- **What it may write itself still holds nothing**, as ADR-0886 decided. A session whose commands wrote nothing, or that holds the rules for what they wrote, is never held here.
- **A read is never held.** It brings the rules as context, after the interval, as before.
- **A failed look says so.** The call is held for the rules for editing any file, since no file is known.
- **Where else it ran is looked at.** A program that ran in another checkout of the project, through `cd` or `git -C`, leaves that directory in `committedElsewhere`, and the next call looks there.

Lervo keeps no list of scripts, wrappers, or programs that commit. Such a list grows with each program an agent runs and misses the next one. The kinds of statement Lervo reads stay the only distinction, so `git status` is held like a script when rules are due.

Giving all the rules as context in one larger answer was not taken. The program would still run, and commit, before the agent reads them.

ADR-0886 stopped holding possible writes because 118 of 212 held calls only read. Those calls were held for what they might write. Here a call is held only when files are known to be written, or could not be seen, and their rules are missing.

## Consequences

The counts below are upper bounds from the same installed day, not a forecast.

| Project | Answers that brought rules | Held on that day | Held at most | Tool calls | Looks added at most |
| ------- | -------------------------- | ---------------- | ------------ | ---------- | ------------------- |
| `lervo` | 8,766                      | 1,149 (13.1%)    | 14.3%        | 18,997     | 15,015              |
| Second  | 12,909                     | 1,073 (8.3%)     | 18.7%        | 22,228     | 16,466              |

- "Held at most" counts every answer that gave a written file's rule in full beside no read. It includes calls whose kind was not recorded. The holds fall on 64 and 685 contexts, with a median of 2 and a 95th percentile of 3 and 4. The text is the text that came as context before. What is added is the repeated call.
- "Looks added at most" counts every such command after another one in the same turn, as if some rule were always awaited. Without this decision some of them already looked. ADR-1056 measured a look at 41 ms at p50 and 59 ms at p95, and at 106 and 229 ms right after the index changed. The hook already misses its 200 ms target at p95, so this makes a missed target worse. It is accepted because a commit without its rules is the failure the hook exists to prevent. The work record `pli_a7d838000bf81693712ef7fd` holds the hook's time. When the slower hook is reverted is decided below.
- The effect is not measured in an installed build. After a release, one installed day counts the same pairs, the held calls, the tokens, and the hook's time.

The slower hook is accepted only within these limits. The measure is the time the hook's server works on a tool call, from the installed hosts' own histograms (`~/.lervo/terminal-hooks/hook-times/`), over whole UTC days and all repositories together. In the 7 days to 2026-12-27, before this decision, 437,149 calls took at most 60 ms at p50 and at most 270 ms at p95.

- **Reverted in the next release** when the first whole day after the installation shows 100 ms or more at p50, or 300 ms or more at p95. This catches a large slowdown early. A busy day can reach it without this change, as 2026-12-22 did, and the hold is then reverted all the same.
- **Reverted in the next release** when the first 7 whole days, taken together, show more than 270 ms at p95. One day cannot decide this: before the change the p95 of a single day moved between 180 and 350 ms, so a good day would hide a slower hook. Over the 7 days above, 20 ms more on every call already gives 290 ms.
- **A day that cannot be read is unknown, never a pass.** The next whole day takes its place. When 10 whole days do not give 7 that can be read, the hold is reverted, because the limit was not shown to be kept. The histograms keep 14 days, so `pli_46357b2fc3acf239002c6f1d` copies each day's counts as it ends and compares them with these limits.
- Reverting takes back the hold before a program Lervo does not read, and with it the added looks. The commits this decision stops are then possible again, so the revert names a record that takes them up.
- Keeping these limits does not meet the 200 ms target, which was missed before too. `pli_a7d838000bf81693712ef7fd` keeps that open.

These commits can still be made without a rule in full:

- one by a script that writes and commits in the same call, since nothing can look between the two; the next call looks at what it committed;
- one by a script that goes to another checkout by a path inside it, which Lervo does not see;
- one by a program that already runs when a context is emptied, or that writes in the background after a read's look has ended the unproven write;
- after a failed look, one of a file that only a rule for its path governs: the look is repeated after 10 seconds and at the `Stop`, and counts as unchecked.

A commit made while the session holds a rule, whose context is emptied later, keeps counting as covered (ADR-0908).

## Verification

- `apps/cli/test/terminal-shell-writes.test.ts`: a program is looked for at once and held though only a rule for some paths is awaited; a read is not held; a failed look holds and is repeated only at the interval; an emptied context holds for the files written before it; another checkout a program ran in is looked at by the next call.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: through the hooks, a script after a shell write is denied with the rule, runs when repeated, and a read after an emptying brings the rule as context.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a held step denies, says that the call did not run, counts the rules still to come, and ends once they are held.
- `packages/adapter-contract/test/shell-statement-calls.test.ts`: the directories a command's unread programs ran in.
