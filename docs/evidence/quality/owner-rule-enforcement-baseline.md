# Owner rule enforcement baseline after the turn judge

Status: `measured`
As of: 2026-12-06

This page holds the figures behind [ADR-0743](../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md) and [ADR-0744](../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md). They come from a copy of the host-private judgment record `.lervo/state/knowledge/turn-judgments.json` and from the room agents' Claude transcripts on the Mac. The window is 13:43 to 14:31 UTC on 2026-12-06, after CLI 0.90.0 shipped the turn judge of ADR-0738: 64 turns, 62 judged and 2 `unchecked`. The last three sections use a later copy that runs to 14:55.

## Turn judgments per rule

`Violated` counts turns. The 11 `c57d` turns name 12 lines.

| Rule                                                 | Kept | Violated | Not judgeable | Turns given       |
| ---------------------------------------------------- | ---- | -------- | ------------- | ----------------- |
| `c57d` conversation language                         | 51   | 11       | 0             | 62                |
| `f6e5` reconcile open work                           | 26   | 1        | 17            | 62 (18 `cleared`) |
| `5a63` hand-overs by mention                         | 24   | 1        | 36            | 62 (1 `cleared`)  |
| `5a3a` root causes                                   | 12   | 0        | 26            | 39 (1 `cleared`)  |
| `47f8` agents mention each other                     | 16   | 0        | 9             | 25                |
| `55bb` Claude implements, Codex reviews              | 6    | 0        | 26            | 32                |
| `71ba` no silent pass                                | 5    | 0        | 2             | 7                 |
| `045d` pull request titles                           | 1    | 0        | 10            | 11                |
| `3b62` reviews in Lervo records                      | 2    | 0        | 6             | 8                 |
| `0336` background watch allowed                      | 3    | 0        | 59            | 62                |
| `d7e1` one Mac host                                  | 1    | 0        | 61            | 62                |
| `2996`, `5185`, `73eb`, `7f11`, `9e87`               | 0    | 0        | 62 each       | 62                |
| `53ad`, `5793`, `6300`, `6342`, `8180`, `99b0` (ADE) | 0    | 0        | 6 each        | 6                 |
| `4506` batch releases                                |      |          |               | 0                 |

## English lines in the room agents' transcripts

Each row counts the room agents' own text messages ("lines") in Korean conversations. A line counts when it has at least 8 letters outside code spans and quotes, and it is English when fewer than one in five of those letters are Hangul. This is an offline measurement only; the judge itself does not count characters (ADR-0738). "The judge" is CLI 0.90.0, in use from 13:43. Every "after it" row counts 13:43 to 14:42, the hour of the rule results below. Each group of rows splits that same set of 343 lines, so the rows of a group add up to it.

| Lines                                                      | English    | Rate  |
| ---------------------------------------------------------- | ---------- | ----- |
| Before the judge shipped (08:58 to 13:43)                  | 208 of 765 | 27.2% |
| After it (13:43 to 14:42)                                  | 20 of 343  | 5.8%  |
| After it, right after a tool answer                        | 20 of 315  | 6.3%  |
| After it, right after a user message                       | 0 of 17    | 0%    |
| After it, after its own line or a compaction               | 0 of 11    | 0%    |
| After it, within 1 line of a hold                          | 1 of 18    | 5.6%  |
| After it, 2 to 15 lines after a hold                       | 4 of 66    | 6.1%  |
| After it, with no recent hold                              | 15 of 259  | 5.8%  |
| After it, within 10 lines of a compaction                  | 10 of 184  | 5.4%  |
| After it, more than 10 lines after a compaction            | 10 of 159  | 6.3%  |
| After it, after a Bash answer with Lervo's English context | 19 of 268  | 7.1%  |
| After it, after a Bash answer without it                   | 1 of 39    | 2.6%  |
| After it, after another tool's answer                      | 0 of 8     | 0%    |

From 14:42 to 14:55, 28 of 121 lines were English: 15 in Haru's turn whose earlier messages were never judged (see "Prompts that arrived inside a turn"), 12 in Eren's, and 1 in Noel's.

## Rule results in one hour

For the turns that started from 13:42 to 14:42 UTC, the copy holds 68 turns and 859 rule results.

| Result          | Count |
| --------------- | ----- |
| `not_judgeable` | 660   |
| `kept`          | 164   |
| `cleared`       | 20    |
| `violated`      | 13    |
| `unchecked`     | 2     |

The 13 violations name `c57d` 11 times, `f6e5` once, and `5a63` once.

## Prompts that arrived inside a turn

The transcripts of the room and its sub-conversations from 13:43 to 14:55 hold 87 prompts. Seven arrived as queued prompts while a turn ran. Three of them (14:09:41, 14:18:54, and 14:45:32) came before the turn had written anything, so no words were lost. Four came after the turn had written words. In each of the four, the next judgment's transcript start equals the byte offset of the queued prompt's line.

| Session                             | Queued prompt | Messages before it, never judged | English among them |
| ----------------------------------- | ------------- | -------------------------------- | ------------------ |
| Haru, `e774ee9b`                    | 14:48:53      | 18 (from 14:36:25)               | 12                 |
| Mira's status line sub-conversation | 14:07:41      | 13                               | 4                  |
| Mira                                | 13:43:57      | 2                                | 1                  |
| Mira                                | 14:11:11      | 4                                | 1                  |

Haru's turn ran from 14:36:20 to 14:54:50 with 28 messages and 80 tool calls. Its only judgment, at 14:54:50, read the messages from 14:49:05 on.

## Holds that named an earlier turn

Entries marked `held` without an `afterHold`: Mira's turn of 14:04:40 and Eren's turns of 14:08:07 and 14:14:06. Each was quoted by the hold of a later turn of the same session (Mira at 14:12:35, Eren at 14:22:22). Every other `held` entry in the copy has an `afterHold`.
