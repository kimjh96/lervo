# Owner rule delivery before confirmed breaks, 2026-12-18 and 2026-12-19

Status: `observed`
Date: 2026-12-19

## Scope

This records the evidence behind the rule delivery cause in [ADR-0852](../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) for `pli_722959722315635ec52bb34b`. For each confirmed owner-rule break, it checks whether the rule reached the session before the act, and in which form: in full, by title, or by ID only. It also counts how often a delivery cut rules for space. Every figure comes from copies of files on this Mac, read without writing to the originals. Times are UTC. The window is 2026-12-18T00:00Z to 2026-12-19T11:15:05Z. Code lines are on `9fde857a9`.

Sources:

- Turn judgments: `/Users/jonghyeok/Lervo/lervo/.lervo/state/knowledge/turn-judgments.json`, copied at 2026-12-19T11:15Z. It holds 965 turns in the window: 538 `judged`, 307 `unchecked`, and 120 `unjudged`. A copy taken 2026-12-20T11:35Z names all 427 unfinished turns `unjudged`, with the same reasons: 264 `timeout`, 153 `check_unfinished`, and 10 `hook_ended`.
- Deliveries: `knowledge.delivery.recorded` events in the project knowledge store `~/Library/Application Support/Lervo/knowledge/prj_ab094111596346d7/events.sqlite`, copied at the same time.
- Gate outcomes: `knowledge.action.checked` events in the same store.
- Transcripts: the byte range each judgment names in `~/.claude/projects/*/<session>.jsonl`. The hook answers appear there as `hook_additional_context` attachments.

A confirmed break is a rule entry with result `violated`. `cleared` entries are not counted. Lervo's promise records (`lervo_promise_records`, 2 entries) are not owner rules and are left out. That leaves 51 breaks of 6 owner rules in 49 of 965 turns.

## What a delivery record holds

- `knowledge.delivery.recorded` has `selectedRuleIds`, `loadedRuleIds`, and `omittedRules` with reason `character_limit` or `not_applicable` (`packages/schemas/src/knowledge-store-event.ts:182-210`). `loadedRuleIds` are rules delivered in full. An omitted rule is named by ID only (`packages/repository-knowledge/src/knowledge-delivery-selection.ts:204-210`).
- It has no call kind. A `tool_call` delivery does not say whether the call was a read, a write, or an action. So "before the act the rule covers" cannot be computed from the record alone.
- The rules for every reply end each prompt answer in full and each tool answer by title. That ending is appended after the delivery is chosen (`apps/cli/src/terminal-knowledge-hooks.ts:136-138`, `apps/cli/src/terminal-prompt-hook.ts:310-328`). It is not part of any delivery record. Only the transcript shows it.
- A compacted session starts again from an empty delivery state (`knowledge-delivery-selection.ts:364`). A hosted session's launch prompt survives compaction. Its rules are recorded once per launch with trigger `launch`.

## Did the rule reach the session before the break

Reach is read since the session's last context reset. A `launch` delivery counts whenever it came, because a hosted session's launch prompt survives compaction. Any other delivery counts only after the last `session_start` before the break, because that start empties the session's delivered set.

| Rule                                                      | Breaks | Full in the last launch before the break | Cut to an ID since the last reset | Not delivered since the last reset |
| --------------------------------------------------------- | ------ | ---------------------------------------- | --------------------------------- | ---------------------------------- |
| `rule_c57d6e8b`, conversation language                    | 29     | 29                                       | 0                                 | 0                                  |
| `rule_6521fb1a`, the owner verifies delivered fixes       | 15     | 15                                       | 0                                 | 0                                  |
| `rule_6fe42568`, never fail silently                      | 3      | 3                                        | 0                                 | 0                                  |
| `rule_c460e176`, success counts only as measured outcomes | 2      | 2                                        | 0                                 | 0                                  |
| `rule_f6e52295`, reconcile related open work              | 1      | 1                                        | 0                                 | 0                                  |
| `rule_4506ba89`, batch releases (scope `release`)         | 1      | 0                                        | 0                                 | 1                                  |
| All                                                       | 51     | 50                                       | 0                                 | 1                                  |

- Each break's session had a `launch` delivery before the turn ended. The median gap from the last launch to the turn's end was 17.3 minutes, and the largest was 830.2 minutes.
- Since the last reset, no break followed a delivery that omitted its rule for space. In 0 of 51, the rule's only appearance since then was an ID.
- Over the whole session, without the reset frame, 50 breaks had their rule in full and 1 had it only as an ID. `rule_4506ba89` reached that session once, named by ID for space (`character_limit`), in a prompt answer at 2026-12-18T05:18:15Z. That was 22.2 hours and 21 `session_start` deliveries before the break.
- `rule_4506ba89` is scoped to the `release` action. In the turn at 2026-12-19T03:31:23Z, the agent decided in words and through `lervo work assign` that a fix would be released on its own. No release action ran, so the rule was not selected. The owner's prompt in that same turn was "Noel의 pli_df20dc97는 바로 출시까지간다" (release Noel's pli_df20dc97 right away). The verdict contradicts the owner's own directive in that turn.

## What the turn carried right before the break

Read from the 47 transcripts that still exist. The other 4 transcript files are gone, so their in-turn form is `unknown`.

| Rule                         | Breaks | Transcript read | Full in the turn's hook answers | Named in the answer right before the break | Absent from the turn | Line followed by more tool calls |
| ---------------------------- | ------ | --------------- | ------------------------------- | ------------------------------------------ | -------------------- | -------------------------------- |
| `rule_c57d6e8b`, every reply | 29     | 27              | 26                              | 27 (26 by title, 1 in full)                | 0                    | 26                               |
| `rule_f6e52295`, every reply | 1      | 1               | 1                               | 1 by title                                 | 0                    | 0                                |
| The 4 other rules            | 21     | 19              | 0                               | 0                                          | 19                   | 8                                |

- The rules for every reply were at hand: the full text in a hook answer of the same turn in 27 of 28 readable turns, and the rule in the hook answer right before the breaking line in 28 of 28. The language rule was broken anyway. In 26 of its 27 readable breaks, more tool calls followed the breaking line in the same turn.
- Of the 4 other rules, 3 apply to every action, and `rule_4506ba89` is scoped to `release`. No placement puts them in every reply. After the launch prompt, no hook answer in the turn named the broken rule, for 19 of the 19 readable breaks of these 21.
- 8 of the 51 breaks quote an action, such as a command or a work record: 6 only an action (3 of `rule_6521fb1a`, 2 of `rule_c57d6e8b`, 1 of `rule_6fe42568`) and 2 both an action and words. Only the turn judge at `Stop`, or the resident after it, reads an action.

## How often deliveries cut rules for space

| Trigger and decision   | Deliveries | Deliveries that cut a rule | Rules selected | Delivered in full | Named by ID only, for space |
| ---------------------- | ---------- | -------------------------- | -------------- | ----------------- | --------------------------- |
| `launch`               | 361        | 0                          | 12,241         | 12,241            | 0                           |
| `session_start`        | 528        | 0                          | 68             | 68                | 0                           |
| `prompt`               | 90         | 31                         | 911            | 83                | 828                         |
| `tool_call`, `context` | 4,194      | 2,418                      | 19,425         | 3,708             | 15,717                      |
| `tool_call`, `deny`    | 515        | 41                         | 1,350          | 1,181             | 169                         |

- At a read, 81% of selected rules (15,717 of 19,425) were named by ID only. This follows [ADR-0729](../../decisions/knowledge/store/0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md): a read names what does not fit, and a write or action is denied until its rules arrive whole.
- Of the 16,714 rule occurrences cut for space in the window, 14,873 (89.0%) arrived in full later in the same session before its next `session_start`, the point at which the delivered set resets. 1,841 (11.0%) did not. Counting any later delivery in the session, across resets, 15,908 (95.2%) arrived in full. Whether a write or action those rules cover followed is `unknown`, because the record has no call kind.
- The session-start line "N more owner rules reach you before the reads and actions they cover" names rules that do not apply yet. It cut 0 rules for space.

## Did the gate deliver before the action

`knowledge.action.checked` records each check of a commit, push, or merge, at the provider hook and at the Git hook. The table counts records; 198 of the 220 `failed_open` records came from the Git hook:

| Action | `allowed` | `failed_open` |
| ------ | --------- | ------------- |
| commit | 760       | 132           |
| push   | 561       | 82            |
| merge  | 158       | 6             |
| All    | 1,479     | 220           |

- 220 of 1,699 action-check records (12.9%) are `failed_open`: no check finished, so whether the action's rules had arrived whole is not known (`apps/cli/src/knowledge-action-gate.ts:279`). These are records, not actions: the pre-tool hook and the Git hook each check one commit or push. To count actions, records are taken in time order. Each record looks at every open action with the same checkout digest and action kind whose last record is at most 30 seconds earlier and that has no record from the same enforcement point yet, and it joins the most recent of them. When there is none, it starts a new action. Looking only at the single most recent action of that checkout and kind instead gives 68 of 1,141 at 30 seconds (review recount from store copies, 2026-12-20). An action is checked when any of its records is `allowed`. No check finished for 64 of 1,137 actions (5.6%). With 10 seconds, it is 75 of 1,163 (6.4%); with 120 seconds, 63 of 1,135 (5.6%). Why each missed was not recorded, so the cause is `unknown`.
- How many file writes ran without their rules for the same reason is `unknown` in this store.

## Unknown

- The in-turn form for 4 of 51 breaks, whose transcripts no longer exist.
- The rules for every reply, as the hooks delivered them, in any record. Only transcripts show them.
- Whether a covered write or action followed any of the 1,841 rule occurrences that were cut and never arrived whole.
- The count of file writes that ran `failed_open`.
- Whether the turn judge weighs an owner directive given in the same turn.
