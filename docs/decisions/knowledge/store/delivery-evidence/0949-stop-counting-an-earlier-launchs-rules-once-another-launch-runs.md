# ADR-0949: Stop counting an earlier launch's rules once another launch runs

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (which of the launch's rules count as delivered), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (how long a launch's rules are held)
Related: [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [knowledge store events](../../../../specifications/knowledge/knowledge-store/events.md), pli_89df186a3d57079d00ddd489

## Context

A hosted launch puts the owner rules for every reply in the session's system prompt, and the hooks count them as delivered (ADR-0728). A relaunch that keeps the conversation replaces that system prompt. The session's state did not say which launch it counted, so a rule that only the earlier launch carried stayed delivered and was not sent again. The records did not say so either, and the reach of ADR-0853 answered that the rule was held.

On 2026-12-25 the transcripts of the sessions that edited files in the two repositories were read. Definitions were written first. Reads, commits, pushes, and the drops themselves were added after the count of edits gave 0.

| Count                                                       | `lervo` | `axli` |
| ----------------------------------------------------------- | ------- | ------ |
| Sessions read                                               | 31      | 31     |
| Sessions whose transcript was gone                          | 13      | 16     |
| Relaunches that kept the conversation and changed the rules | 101     | 56     |
| Drops of a rule still in force with the same text           | 167     | 57     |
| Drops with any read, edit, commit, or push after them       | 33      | 1      |
| Drops with such an act that the rule covers                 | 0       | 0      |

So the defect is real and no harm was found, but few drops had an act after them that could have shown any. Files written by a shell command, assignments, reviews, claims, merges, and pull requests were not counted. Every dropped rule had been narrowed since the earlier launch. In 32 of the 224 drops, a hook had also given the rule earlier in the same context.

For 2,295 pairs of a change and a rule, the records answered "held" 219 times where the transcript showed the rule was not there.

## Decision

- **The state names the launch whose rules it counts.** When a hook's environment names another launch, or none, the rules only the earlier launch carried stop counting as delivered. Each goes again where it applies, unless the new launch carries it at the same hash. A rule a hook answer gave in the same context stays delivered.
- **The record names what was dropped.** The `launch` record that notes the change lists those rules in `omittedRules` as `not_applicable`. The event schema does not change.
- **A rule narrowed since the launch still counts** while it is in force at the hash the launch wrote, because its text is in the system prompt. Scope decides when a rule is sent, not whether the context holds it.
- **Reach follows the running launch.** An emptied context records again what the running launch carries. So the reach reads the `launch` records of the current context, or the earlier ones when that context has none yet. A rule counts only if no later `launch` record dropped it.
- **A write is judged by what the running launch carries**, not by the state from before the hook read it.

## Consequences

- A session that was running before the upgrade does not know which launch its marks came from. It keeps them until its context is next emptied.
- Records written before this change do not name a drop, so for a relaunch inside one context they can still overstate reach. Reading the same 2,295 pairs with the changed code leaves 11 such answers. The opposite error rose from 0 to 9, all on narrowed rules that the old records do not name as carried.
- These figures come from the changed source read on recorded data. The effect in the installed product is not measured yet.

## Verification

- `apps/cli/test/session-prompt-hooks.test.ts`: a relaunch that dropped a rule, one that kept it, a session a terminal reopened, a relaunch with no evidence, and a rule narrowed since the launch.
- `apps/cli/test/emptied-context-record.test.ts`: the dropped rule is brought again by a write, and the first write after a launch counts the rules that launch carries.
- `packages/repository-knowledge-runtime/test/rule-delivery-reach.test.ts` and `knowledge-delivery-rule-forms.test.ts`: the reach before an act, and the dropped rules read from a record.
