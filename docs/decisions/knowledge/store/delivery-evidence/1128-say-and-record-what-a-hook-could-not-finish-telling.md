# ADR-1128: Say and record what a hook could not finish telling

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0854](../turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (what a delivery that did not finish leaves)
Related: [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md), [ADR-0968](../turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md), [ADR-0855](../0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), `pli_203e3eab06f263606e70fbe7`

## Context

A provider hook tells an agent several things within fixed limits: the breaks in its words, the breaks in committed text, changes of its work, and a trial's request. Each step caught its own failure and answered `null`, the same value as nothing to tell. So a step that ran out of its 500 ms, found its record locked for 200 ms, or could not read it left no trace, in the answer or anywhere else. That breaks the owner rules `rule_71ba2fb394f82b0827829cd2` and `rule_6fe4256829e1cefe842eff64`.

What became of the untold text differed:

- A break stayed untold, or was marked untold again, and the next call told it. When marking it untold failed too, no call told it and nothing said so.
- A change of the agent's work was kept as told before the answer went out. Past the limit it was lost.
- Git not answering where a commit stands read as "not here". Git not reading whether the checkout runs its repository's own hooks read as "it does not".

Tests met the same limits. With the limits set to 0, 62 of 137 tests in nine files failed, and one failed in CI because the machine was slow.

## Decision

1. **Every bounded delivery ends as told, nothing, or unfinished with its cause** (`apps/cli/src/hook-delivery.ts`). The causes are `deadline`, `lock`, `failed` with the failure's name and code, `not_taken_back`, and `not_marked`. A function that could not find out throws; only what it looked at and found empty is nothing.
2. **The answer says so.** The tool call's context gains one line for each, `hook_delivery_unfinished (<delivery>: <cause>)`, with what was not looked at and that the next tool call looks again. The call is not held. A duty check's request is left out of the answer, since naming it would tell a control turn of its trial ([ADR-0974](../agent-memory/0974-try-having-an-agent-record-a-texts-duties-before-its-next-step.md)). A denied call carries its denial alone.
3. **It is recorded after the answer**, in `.lervo/state/knowledge/hook-delivery-misses.json`: time, delivery, cause, and failure name, with no text, path, or session. The file keeps seven days and at most 512 entries, and `countedFrom` says from when it counts. The attention report shows the last day as `hook_delivery_unfinished`. A record that cannot be written is said on the error stream.
4. **The next call tells it.** A break marked for an answer that went out without it is marked untold again. Nobody waits for that write, so it waits up to 5 seconds for another writer. If it still fails, the record holds `not_taken_back`, and the attention report names `lervo knowledge rules violations`, which lists the break. A change of the agent's work, and how far the call read, is kept only once the answer is out. When that cannot be kept, the record holds `not_marked` and the next call reads the same again.
5. **The limits stand in one table and are handed in** (`apps/cli/src/terminal-hook-limits.ts`). The product's values are unchanged. Every test gets 60 seconds for each step from a setup file, and a test of a limit sets the limit it means.

## Alternatives not taken

- **Longer limits.** Each tool call would wait longer, and a slow enough machine would still pass a longer limit silently.
- **Running a failed test again.** It hides the product's defect.
- **Marking a break told only after the answer, as for a work change.** A break denies its call. If its mark could never be written, every call would be denied without end. A work change told twice costs a line.

## Limits

- A change of work may be told twice when its mark cannot be written after the answer.
- A record that stays unreadable has its line in every tool call until somebody repairs it.
- The look at a turn's end is recorded and not said, because it runs after the answer.
- How often installed hooks leave a delivery unfinished is unknown before this change, since nothing recorded it.

## Verification

- `apps/cli/test/hook-delivery-misses.test.ts`: each cause, the words, the record's bounds, a break that could not be marked untold, and the attention item from the record itself.
- `apps/cli/test/hook-delivery-unfinished.test.ts`: the real hook with the breaks' record held, its time over, and the whole hook's time over. Each time it says so, records it, and its next call denies for the break.
- `apps/cli/test/terminal-work-change.test.ts`: a change whose answer came too late is told by the next call.
- `apps/cli/test/terminal-hook-limits.test.ts`: the product's values, and that tests do not use them.
- With every bounded step of a hook delayed by 1.5 seconds, 159 of 159 tests in the 11 files that call these steps passed.
- **After release and install:** the unfinished deliveries of a day by cause, beside the number of tool calls.
