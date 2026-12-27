# ADR-1041: Tell every open break of committed text in one denied call

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0968](0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md) (how many breaks a denial tells), [ADR-1020](1020-review-what-an-agent-answers-for-a-break-of-committed-text.md) (where an agent finds the breaks a text only counts), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-1032](../../../operations/diagnostics/1032-print-a-failures-code-first-and-the-usage-only-for-a-wrong-command-line.md), pli_0009aa23d9ca56b0d743fd4b

## Context

ADR-0968 denies a tool call for at most three breaks of committed text. A commit with more breaks denies one call after another until all are told. On 2026-12-27 the 64 breaks of commit `d623c94d3` denied 22 calls. The command that answers a break is itself a tool call, so it was denied for other breaks before the first answer could be recorded.

Cause: the number of denied calls grew with the number of breaks, because the text was bounded by a count and not by the room it has.

The host's live records on 2026-12-27 held 317 commits with breaks, and 93 of them had more than three. The largest had 58. Of 1,123 breaks, the median rule text was 600 characters, the quote 48, and the reason 110. Breaks of one commit often share a rule, so repeating the rule's text for each took most of the room.

## Decision

- **One denial tells every open break the checkout can be told of.** All of them are marked told in the same write, so none of them denies a later call.
- **The room of the hook's answer is the bound, not a count.** The text states each rule once, with its breaks under it. It names as many breaks as fit in what the rest of the answer leaves, and always at least one.
- **A break that does not fit is counted, and kept as counted only.** The denial says how many there are and which command names them. The record marks each `leftOut`. The mark goes when the break is named at a turn's end or told again. `lervo knowledge rules violations` says it of each such break, in its line and in `--json`, and beside the count of each state, also after the break is corrected. So a break told only as a number never reads as one the agent was shown.
- **`lervo knowledge rules breaks` names the open breaks.** It lists the told breaks of the current checkout that still stand and have no answer. It also counts those on commits the checkout does not stand on, and those not told yet. It says which of them were told only as a number. It changes nothing. `--json` gives the same data.
- **What was marked for an answer nobody waited for is taken back.** This holds for a denied call and for the question at a turn's end. A break gets its earlier marks back unless something else was recorded of it since. This runs when the late write ends. A process that exits before that leaves the marks, but the break stays open and the next turn's end names it.

## Consequences

- A commit's breaks deny one call when one check found them. A later check that confirms more breaks can deny one more call, and that call can be the answering command.
- An agent with more breaks than fit has to run a command to see the rest. A turn's first end still asks for breaks of which nothing was said.
- The denied call carries a longer text than before, within the same limit on the hook's answer.

## Verification

Boundary tests cover one denial for many breaks, the room, the counted rest, the answering command that follows, and the read-only list: `packages/repository-knowledge-runtime/test/owner-rule-written-told.test.ts`, `apps/cli/test/written-send-back-delivery.test.ts`, `apps/cli/test/written-answer-command.test.ts`, and `apps/cli/test/written-break-report.test.ts`. They also cover that the rules for every reply stay whole beside many breaks, and that a question past its time leaves no mark. Seventeen faults put in one at a time each failed a test.

The new text was also composed from one repository's records as they stood on 2026-12-28, with a built CLI and a room of 8,500 characters. The 22 commits with more than three breaks held 229 breaks. By the old bound they take 87 denied calls, by the new one 22. All breaks fit for 19 of the 22 commits, and 39 breaks were left as a number. The largest commit had 58 breaks, and 31 were named. Composing one text took 0.6 ms at most. This is a replay that takes each commit's breaks as found by one check. The count on an installed CLI is kept in pli_0009aa23d9ca56b0d743fd4b.
