# Auditing what a denied call did

Status: `active`
As of: 2026-12-08

A `tool_call` denial reads a call's text before it runs, and text cannot see everything: a file an earlier call wrote, or a path another language computes ([ADR-0761](../../../decisions/knowledge/store/0761-read-a-denied-calls-own-files-and-bound-what-text-can-see.md)). The guarantee for both kinds of denial is this audit, read after the fact from each agent turn's own evidence. [Knowledge delivery](delivery.md) says how a denial refuses a call.

## What the audit reads

- **Which turns.** Each agent turn the turn judgment record names, once, after it settles: its entry last changed at least 10 minutes earlier, so a held turn's continuation is in it, and the turn ended within the last 2 days. A session no launch record names is the owner's or unmanaged, and its calls are never refused, so it is not audited ([ADR-0743](../../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md)). One cycle reads at most 40 turns, oldest first; the rest wait for the next cycle.
- **Which calls.** The turn's transcript range, at most its last 1 MiB, read through the provider adapter's `turnToolResults`. Each call comes with its input, its output, its working directory, and when it was called and answered. A call the provider recorded as refused before it ran, such as one a Lervo hook refused (`PreToolUse:<tool> hook error:`), had no effect and is skipped.
- **Which rules.** Each rule in force with a `tool_call` denial, checked against a call only when its current profile was decided no later than the call; a call with no time is checked against the rules decided by the turn's end.
- **The forge is never read** ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). The evidence is what the session itself recorded:
  - `deny github_review`: a review, review comment, or issue comment URL the call's output printed, `https://github.com/<owner>/<repository>/(pull|issues)/<n>#(issuecomment-|pullrequestreview-|discussion_r)<id>`. A line that is the URL alone counts unless the call's input names that URL or its kind, as a search or a read does. A JSON object that is the whole output counts when its `html_url` is such a URL and its `created_at` or `submitted_at` falls within the call, with two minutes of margin either side for clock skew; a JSON list is a listing and never counts.
  - `deny path <directory>`: a path the provider's reading says the call wrote, compared with the directory as the hook compares it, symbolic links followed.
  - `deny pull_request_title` has no effect the audit reads.

## The record

The audit writes `.lervo/state/knowledge/denial-effects.json` under the checkout, readable only by its owner, with `schemaVersion: 1` and one entry per audited turn, oldest first. An entry older than 2 days is dropped at the next write, and the record keeps at most 4,000.

| Field                                                   | Meaning                                                                                                                                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turnKey`, `at`, `agentId`, `sessionDigest`, `provider` | The turn, when it ended, and whose session ran it.                                                                                                                                              |
| `coverage`                                              | `whole`; `tail` when the turn's range was longer than 1 MiB, so its earlier calls were not read; `none` when nothing was read.                                                                  |
| `unread`                                                | For `none`: `provider` when the provider's reading has no `turnToolResults` (Codex today), `transcript` when the turn's range could not be read.                                                |
| `misses`                                                | At most 20 per turn: `ruleId`, `title`, `check`, `effect` (at most 300 characters, such as `posted <URL>` or `wrote <path>, under ~/orca`), and `at`, the call's answer time or the turn's end. |

The record never holds a command, a call's output, or a turn's words, only the effect's URL or path. A record that does not read is never rewritten: the cycle reports `record_unreadable`, and attention asks the owner to repair it. A judgment record that does not read audits nothing that cycle (`judgments_unreadable`).

## Attention

The [attention report](../../execution/operating-attention/report-contract.md) reads the record at each inspection:

- `owner_rule_denial_missed`: one item per session and rule with a miss, naming the agent, the rule's ID, title, and check, the count, and the first effect and its time. It is the working agent's to act on: undo the effect where it can be undone, and find why the hook let the call run. Nothing waits for the owner.
- `denial_effects_unaudited`: one item while any turn of the last 2 days was not read whole, counting `provider`, `transcript`, and `tail` turns and naming the oldest. A breach in them is not known, and the item says so instead of passing them (owner rule `rule_71ba2fb394f82b0827829cd2`). The owner reads it; nothing waits. When the record itself does not read, the item names its path, and repairing that file is the owner's.

The cycle is a step of the knowledge resident's owner-turn work. It makes no provider call and no network call, and runs on the host's resident for each repository it serves.
