# ADR-1096: Give a start enough parts for every rule its session is due

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (how many part handlers a start has)
Amended by: [ADR-1099](../delivery-evidence/1099-give-a-hosted-session-the-handlers-its-worktrees-settings-lack.md) (a hosted session brings the parts its worktree's settings lack)
Related: [ADR-0970](0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md), [ADR-1078](1078-give-an-emptied-context-the-rules-for-the-acts-its-session-took.md), [ADR-1067](1067-hold-a-program-lervo-does-not-read-until-the-rules-for-written-files-are-whole.md), pli_eb0283a8

## Context

A start after a compaction gives back the rules for the files the session wrote and for the acts it took, in the parts that the set for every action leaves free. A rule no part had room for comes before the next call it covers. Since ADR-1067, a program Lervo does not read is held until the rules for the written files are whole. A held call does not run, and the agent sends it again. Each time, the provider reads the whole context once more.

The transcripts of this host from 2026-12-28T18:49Z to 2026-12-29T00:49Z, the first six hours of 0.109.0, show the starts out of room in axli:

|                                                                      | axli         | lervo       |
| -------------------------------------------------------------------- | ------------ | ----------- |
| Compactions                                                          | 208          | 85          |
| Starts that filled all four parts                                    | 206          | 18          |
| Starts that said more parts were to come                             | 194          | 0           |
| Parts still to come: one, two, three                                 | 19, 134, 41  | 0, 0, 0     |
| Calls held for the rules of written files, after one of these starts | 410          | 30          |
| Of them, within the first five calls                                 | 353          | 11          |
| Rules those calls brought, and how many that start had given         | 1,485, and 9 | 179, and 29 |

So the held calls brought what the start could not hold, about two parts for each compaction and in about two calls. The 410 calls were 16% of axli's 2,572 requests.

## Decision

**A start has eight part handlers instead of four.** The largest start counted needed seven. A handler with no part left prints nothing.

- **No rule is dropped or shortened, and no hold is loosened.** The same rules reach the session, before its first call. ADR-1067's hold stays the backstop for what no part printed.
- **The bound stays.** A start that needs more parts than its settings have handlers says how many are to come, as before. The last handler in the settings files says so, not the eighth, because a checkout may hold the settings of an older release. A longer list of rules is a reason to look at their scopes, not at this number.

## Consequences

- The start of an axli session carries about two more parts. The held calls carried the same text before, so the text does not grow by what they brought. A rule whose act never comes is carried without need, as ADR-1078 counted.
- Four more short processes run at each start, clear, and compaction, also where no part is left for them. Run at once on the installed 0.109.0, 20 alternated pairs at a load of 45, four took 624 ms at the median (1,218 at most) and eight 802 (1,426 at most), with 1.0 s more processor time for each start. The host serves the handlers, so its own processor time is not in that number.
- Settings from an older release have four handlers until `lervo upgrade` merges the new group, and a checkout that has not merged the default branch keeps them after that. Its fourth part says how many are to come, and they come before the calls they cover. A runtime older than this release refuses the parts past four, and answers nothing for them.

## Rejected alternatives

- **Remove ADR-1067's hold.** It closes a real gap: 53 of 4,040 pairs of a commit and a rule were committed without the rule.
- **Bring the rest beside the next call without holding it.** ADR-1078 rejected this. A read and a commit can come from one response, and the commit would run before the agent read the rule.
- **Longer parts.** Claude Code takes a handler's answer whole only up to 10,000 characters.

## Verification

- `apps/cli/test/written-rules-at-start.test.ts` and `apps/cli/test/terminal-rule-part-hook.test.ts` run the parts by the constant: whole rules, one part each, and the notice in the last. `packages/repository-knowledge/test/terminal-rule-part-handler.test.ts` covers the merged settings.
- **After install**, over six hours of the same two projects: calls held for the rules of written files for each compaction, and starts that said more was to come, with their counts. The calls among the first five after a start are what missing room causes, so they are counted apart: 1.70 for each compaction in axli before (353 of 208), and 0.13 in lervo (11 of 85). More than 0.13 in axli means that room was not the whole cause, and the record is opened again. Later held calls come from files and acts new since the start: 17 calls were held after the 14 axli starts that had room for every rule, 2 of them among the first five. Commits without their rule are counted as in ADR-1067.
