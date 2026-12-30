# ADR-1054: Give an emptied context the rules for the files the session last wrote

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0970](0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md) (whose files' rules a start prints)
Amends: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md#an-emptied-context-gets-the-turns-rules-back-at-its-first-tool-call) (when the rules for written files are due, and when they stop being due)
Amended by: [ADR-1078](1078-give-an-emptied-context-the-rules-for-the-acts-its-session-took.md) (a session also remembers the kinds of action it took)
Amended by: [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md) (a command that may commit is held for the remembered files too; taken back by [ADR-1136](1136-let-a-program-lervo-does-not-read-run-while-rules-for-written-files-are-missing.md))
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md)

## Context

A shell command that may write is not held for the rules for editing, because Lervo cannot know that it writes (ADR-0860). When its context lacks those rules, the first shell write runs before them. ADR-0970 closes this only for a context emptied in a turn that had already written. A context emptied between turns, or before a turn's first write, starts without them.

The installed records of the `lervo` project, where a turn is late when a rule was recorded missing at its end:

| Installed records                           | Turns that wrote | Late | Late turns whose session had written in an earlier turn | Missing pairs of a turn and a rule |
| ------------------------------------------- | ---------------- | ---- | ------------------------------------------------------- | ---------------------------------- |
| 2026-12-26, UTC day                         | 298              | 132  | 131                                                     | 2,244                              |
| CLI 0.106.7, 2026-12-27 07:32Z to 20:45:45Z | 186              | 53   | 53                                                      | 841                                |

The rule was mostly one the session had met before. In the 0.106.7 window an earlier writing turn of the session had met 807 of the 841 pairs. The question was how many earlier turns to remember. For each number of last writing turns, this counts the late turns whose missing rules all lie in them, and what the start would carry for nothing:

| Remembered writing turns | 0.106.7: turns covered whole | 0.106.7: pairs covered | 0.106.7: remembered rules the turn never met | 2026-12-26: turns covered whole | 2026-12-26: pairs covered |
| ------------------------ | ---------------------------- | ---------------------- | -------------------------------------------- | ------------------------------- | ------------------------- |
| 1                        | 36 of 53                     | 724 of 841             | 322 of 4,423 (7%)                            | 90 of 132                       | 1,833 of 2,244            |
| 2                        | 39                           | 732                    | 582 of 4,787 (12%)                           | not counted                     | not counted               |
| 3                        | 42                           | 741                    | 786 of 5,036 (16%)                           | 113                             | 2,021                     |
| All                      | 49                           | 807                    | 2,132 of 6,521 (33%)                         | 128                             | 2,210                     |

A session that then only reads pays for rules it does not use. Of 503 contexts in the 0.106.7 window, 22 had no write, and 17 of those received the rules for editing anyway. On 2026-12-26 it was 17 of 721.

Limits of these counts: a rule counts as met when a turn's record names it as held or missing, which does not say for which path. Whether the context was emptied before each late turn was not separated, so the covered turns are the most this can reach, not a forecast.

## Decision

A session remembers the files of its last turn that wrote, as `lastWrittenPaths` in its host-private state, at most 64 paths. A turn that wrote nothing leaves them. When the provider empties the context, the rules for editing are due for the files the running turn wrote or, when it wrote none, for those remembered ones. The start's part handlers print them, and the next tool calls bring what no part printed, both as in ADR-0970 and ADR-0908.

- **A prompt does not end them.** An emptying is often followed at once by a prompt. Rules that are due stay due past it, until they are given.
- **A new turn's write does not end them either.** While they are due, the files this turn writes join the remembered ones, at the next prompt and at another emptying too. Otherwise one write to an uncovered file would drop the rules that did not fit. Once all are given, this turn's files take the place of the remembered ones, so an emptying after that brings the rules for this turn's files alone.
- **They are not this turn's writes.** The remembered files choose rules and nothing else. The count at the turn's end, the check of its files, and the commit gate read only what this turn wrote.
- **The line says which turn.** For files of an earlier turn alone, the heading tells the agent to follow the rules at its next edit. It does not ask it to check those files again, since the turn that wrote them was checked.
- **A file only the `Stop` finds is remembered too.** It joins the turn's written files once it is counted.
- **A provider that shows no emptying remembers nothing.** Codex empties the delivered set at each prompt, so remembered files would bring their rules at every prompt. Its possible writes stay as they are.

One turn is remembered, not more. A second adds 3 of 53 turns and 8 of 841 pairs, and nearly doubles the rules a turn never uses.

Holding every possible write until the rules arrive was not taken: ADR-0860 rejected it for the commands it would stop that write nothing.

## Consequences

- In the 0.106.7 window at most 36 of the 53 late turns would have started with every rule they missed. The other 17 need a rule their session's last writing turn did not meet, and stay late. The effect is not measured in an installed build. After a release, one day of installed records counts late turns over all turns that wrote.
- A start that empties such a session opens the knowledge store in each part handler, as ADR-0970 measured (228 to 280 ms at p95 in a development build, within a 30-second limit). It looks at the checkout only when a command of the running turn may have written. Tool calls gain no look and no store read once the rules are given.
- Files joined while rules stay due are kept at 64 together, the newest. Past that, the rules only the older ones need are not brought back.
- A session that reads only, after it once wrote, receives the rules for editing at each emptying.
- When a `Stop` keeps the turn going and a shell command writes the same file again, that file is counted once for the turn, as files found at a tool call already were.
- A state written by an older CLI has no `lastWrittenPaths`, so its session gains them at the end of its next turn that writes. An older CLI drops the field when it writes the state.

## Verification

- `apps/cli/test/written-rules-at-start.test.ts`: the parts print the rules when the context empties after the writing turn, before the next turn's first write, and after a turn that wrote nothing, and the next write then runs at once; what stays due outlives a prompt, and a new turn's write elsewhere, followed by nothing, a prompt, or another emptying; the earlier turn's files never count as this turn's, and a shell write of the same file is still counted at the `Stop`.
- `apps/cli/test/terminal-shell-writes.test.ts`: remembered files select rules without a look, this turn's files join them only while their rules are due, and the line names an earlier turn only when no file of this turn stands beside them.
- `apps/cli/test/knowledge-codex-delivery.test.ts`: a provider reset at each prompt remembers nothing.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: the heading for an earlier turn's files asks for no new check.
