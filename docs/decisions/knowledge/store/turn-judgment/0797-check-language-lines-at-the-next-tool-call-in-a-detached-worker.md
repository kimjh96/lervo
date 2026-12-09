# ADR-0797: Check language lines at the next tool call in a detached worker

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) ("A line check at the next tool call"), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), pli_e4a6816cff12b65430348d7c, pli_175444bb572b52f54bc897bc

## Context

Under ADR-0770, a break of an owner rule that fixes the conversation language (`fixedLanguage`) is counted and never held. In the 3 hours after CLI 0.96.0 was installed at 15:32Z on 2026-12-08, the turn judge confirmed 16 violations. 14 were such lines, and each reached the owner with no correction. No code on main checked a line before its turn ended.

ADR-0744 placed that check at the next tool call. It handed the words to the resident context server, and at `Stop` the turn judge read only the words after the last finished check. Its denial asked the agent to restate the line, which ADR-0770 refuses for every hold: a shown line cannot be taken back.

## Decision

The line check ships first for `fixedLanguage` rules. The 10-minute check of a long turn and the other `turn_words` rules of ADR-0744 stay open as a follow-up.

### Who is checked

An agent at step 2 or higher of ADR-0744 for a `fixedLanguage` rule that is still counted only. No other agent's tool call reads the transcript or starts a check.

### A detached worker judges the words

The tool hook starts a detached `line-check` process of the hook runtime, the same way it starts the knowledge worker, and never waits for it. A served hook hands the launch to its client. A terminal with no context server running still gets its check, and the server's run limit never cuts a judgment short.

The worker names the turn the way `Stop` names it. It judges the words since the turn's start, or since the end of the turn's last check, against the check's rules only. It uses the same two calls as the turn judge, and its calls end after 60 seconds. Words that no open turn or prompt names are left to `Stop`.

### The hook's share

The line check gets 1 second of `PreToolUse` and runs beside the knowledge delivery. Past that second, the call runs and the work is reported as abandoned under `line_check`. A session has at most one running check. A new check starts only when the transcript grew past the last check's end.

### The record

`.lervo/state/knowledge/turn-line-checks.json` is host-private. It keeps 7 days and at most 2,000 checks. Each check has its ID, the session digest, the agent, the rule IDs, its start and update times, its status, the turn key, and the transcript range. A judged check also has each confirmed violation's rule, item, and quote (at most 300 characters), and the time a call was denied for it.

A check is `running`, `judged`, or `unchecked` with a reason. A check left `running` for 90 seconds reads as `unchecked` (`worker_ended`). One whose worker could not start reads as `launch_failed`, and one whose words no turn names as `turn_unnamed`. No check is ever read as kept. When the record cannot be read, no check starts, no call is denied, and nothing writes over it.

### The denial asks only for later lines

A judged check of the session that found a violation, finished in the last 30 minutes, and denied no call yet denies the next call once. The denial quotes the line and says it is already shown and stays as written. It asks only that the agent's later lines keep the rule, and the call runs when the agent sends it again.

The step-2 line in each prompt makes the same request: a line already shown stays as written, and the rule is kept from the next line on.

A finding is marked denied only for a call that is denied. The hook writes the mark under the record's lock only while its second still runs, and it answers with the denial only if the second still runs after the write. If the second ran out during the write, the hook takes the mark back, so the next call is denied instead. Before this, a mark that landed after the second left a finding marked denied for a call that ran, and no later call was denied for it (pli_7730261268d655cce8d80761).

A hook process that exits between a late write and its take-back still leaves the mark. A served hook does not exit there, because the context server waits for the work a deadline abandoned before its next hook. In either case the turn judge still counts the break at `Stop`.

### `Stop` is unchanged

The turn judge still judges the whole turn and counts each break once, so the count that drives the steps of ADR-0744 stays in one place. A line check corrects a break and never counts one. A check that did not finish needs no rule of its own, because `Stop` judges its words like every other word of the turn.

### The report

`lervo knowledge rules violations` prints the window's line checks by outcome. Each counted violation shows when a line check found it and when a call was denied for it, matched on turn key and rule. A report whose line check record could not be read says so instead of showing none found.

## Rejected alternatives

- **Hand the words to the context server, as ADR-0744 wrote.** A session whose server is down or restarting would get no check, and the server ends a request at its 25-second run limit, while two calls and their checks can take longer under load.
- **Let `Stop` read only the words after the last finished check.** The count would then come from two places, and a check that wrote its result after `Stop` read the record would be lost from it.
- **Ask the agent to restate the line.** The line is already shown. ADR-0770 refuses any request to write a shown message again, and the restated line reads to the owner as a second copy.

## Consequences

- An agent at step 2 for a language rule gets one extra judgment per stretch of words between tool calls. An agent at step 1 pays nothing.
- A break written in the last message of a turn, after the last tool call, reaches no line check. The turn judge counts it at `Stop`.
- The line check's part of a tool hook ends within 1 second and runs beside the delivery. A tool hook whose delivery answers sooner can wait up to that second.

## Verification

- `apps/cli/test/turn-line-check-deadline.test.ts`: with a slow agent lookup and another hook holding the record's lock past the hook's second, the first call runs, the finding stays unmarked, and the next call is denied for it once.
- `apps/cli/test/turn-line-check.test.ts`: a call after a confirmed English line is denied once, quoting it, and the call after it runs. A hook that stopped waiting writes no mark, and a mark written as its second ran out is taken back. A finding another hook marked first denies nothing, and only the session's own findings that finished in the last 30 minutes deny a call. No rules are read while the session's check runs, and only an agent's language rules at step 2 or higher are armed. The worker never writes over a check that read as ended, judges only the check's rules, and records failed calls, an unchecked judgment, unreadable rules, and words no turn names as unchecked. A Korean line passes, and a new check judges only the words since the last one. A judgment that never answers delays no call. Each hook answers within 3 seconds. A check that could not start, or whose worker ended, reads as unchecked. The violations report shows the line check of a counted violation and says when the record could not be read.
- `packages/repository-knowledge-runtime/test/turn-line-checks.test.ts`: the record never writes over a file it cannot read, keeps at most 2,000 checks, and drops a check older than 7 days even when far fewer are kept.
- `apps/cli/test/stop-hold-contract.test.ts` reads the denial, the repeat line, and every literal of the line check's tool module against the pattern that refuses a request to write a shown message again.
- In use: in the 3 hours after the release that carries this is installed, `lervo knowledge rules violations` shows each language break that was found at a line check, compared with the 14 of the 15:32Z window, and no agent line restates a shown one.
