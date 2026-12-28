# ADR-0970: Print the rules for written files at the start that emptied them

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md#an-emptied-context-gets-the-turns-rules-back-at-its-first-tool-call) (when a turn's rules come back after its context is emptied)
Amends: [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (where a rule for editing arrives)
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (which rules a start's parts print)
Amended by: [ADR-1054](1054-give-an-emptied-context-the-rules-for-the-files-the-session-last-wrote.md) (a start prints them for the session's last turn that wrote, not only the running one)
Amended by: [ADR-1075](1075-give-an-emptied-context-the-rules-for-the-acts-its-session-took.md) (a start also prints the rules for acts the session took, and groups share a part)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-0860](0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md)

## Context

A compaction in the middle of a turn that wrote empties the rules for its files. ADR-0908 brings them back from the first tool call on. The installed records show why that is late. A context counts here when it was emptied during a turn that had written and a rule was recorded missing at the turn's end:

| UTC day                        | Such contexts | First write that ran was proven | Only possible | Some of the rules never came | Calls from the first write to the last rule, p50 / p90 / max |
| ------------------------------ | ------------- | ------------------------------- | ------------- | ---------------------------- | ------------------------------------------------------------ |
| 2026-12-24                     | 244           | 127                             | 117           | 62                           | 5 / 14 / 22                                                  |
| 2026-12-25, until about 16:20Z | 236           | 109                             | 127           | 41                           | 6 / 17 / 30                                                  |

The calls column covers every late context of the day, 328 and 330, including those not emptied after a write. A possible write is a shell command that may have written, so the count of real writes before the rules is unknown.

The rules due at one emptying in a turn that wrote take 10,281 characters at the median and 25,801 at most, over 502 emptied contexts on both days. The four parts hold 33,600 characters, and in a hosted session the set is in the system prompt, so they are otherwise empty.

## Decision

The part handlers of the start that emptied the context print, after the rules for every action, the whole rules for every file the turn wrote ([delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#the-written-files-rules-at-a-start)). They are the rules the next tool call would bring, chosen by the same look and the same selection, so there is no second rule list to keep. No call is held for them and no rule is added.

What no part printed stays due, and the next tool calls bring it as ADR-0908 says. When the rules cannot be read, part 1 says so with the code `written_rules_failed`, and nothing counts as delivered.

## Consequences

- When the first call after an emptying is itself a shell write, only the rules no part printed arrive with it instead of before it.
- Each part handler of a start that emptied a turn that wrote opens the knowledge store and looks at the checkout. In a development build on one Mac, against a store of 187,270 events and with four handlers running at once, reading the set and these rules took 228 to 280 ms at p95 over four series of 25, inside a 30-second hook limit; the set alone took 4 to 64 ms. This is once per emptying, not per tool call. An installed build is not measured.
- This does not reach a context that was emptied before the turn began or before its first write: 84 of 328 late contexts on 2026-12-24 and 94 of 330 on 2026-12-25. In a session without a session block the set takes some of the parts first, and rules past the fourth come with the next calls.
- The effect is not measured yet. After a release, the same count on installed records shows whether fewer such contexts end with a late rule.

## Verification

- `apps/cli/test/written-rules-at-start.test.ts`: the parts print the rules for written files whole, before or after the start's own handler ran; the next write then runs at once and gets none again; a turn that wrote nothing gets none; a look for other files that failed is said beside a file the session knows it wrote; a failed read is named and the rules stay due; parts keep whole rules within the limit.
- `apps/cli/test/terminal-rule-part-hook.test.ts`: the parts of the rules for every action are unchanged.
