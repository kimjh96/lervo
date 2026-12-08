# Owner rule enforcement baseline after the turn judge

Status: `measured`
As of: 2026-12-06

This page holds the figures behind [ADR-0743](../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md) and [ADR-0744](../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md). They come from a copy of the host-private judgment record `.lervo/state/knowledge/turn-judgments.json` and from the Claude transcripts of the project's conversations on the Mac. The window is 13:43 to 14:31 UTC on 2026-12-06, after CLI 0.90.0 shipped the turn judge of ADR-0738: 64 turns, 62 judged and 2 `unchecked`. The last three sections use a later copy that runs to 14:55.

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

## English lines in the project's conversations

Each row counts the agents' own text messages ("lines") in every Claude transcript under the project's Lervo workspaces. From 13:43 to 14:55 these are the main sessions of the room's nine agents and five sessions in the room's sub-conversations; before 13:43 they also include the project's other conversations that day. A line counts when it has at least 8 letters outside code spans and quotes, and it is English when fewer than one in five of those letters are Hangul. This is an offline measurement only; the judge itself does not count characters (ADR-0738). "The judge" is CLI 0.90.0, in use from 13:43. Every "after it" row counts 13:43 to 14:42, the hour of the rule results below.

The rows after the second split its 392 lines three ways: by what came right before the line, by distance from a hold, and by distance from a compaction. The rows of each split add up to 392. The last three rows split only the 363 lines right after a tool answer, by the tool.

| Lines                                                   | English     | Rate  |
| ------------------------------------------------------- | ----------- | ----- |
| Before the judge shipped (08:58 to 13:43)               | 364 of 1443 | 25.2% |
| After it (13:43 to 14:42)                               | 30 of 392   | 7.7%  |
| After it, right after a tool answer                     | 30 of 363   | 8.3%  |
| After it, right after a user message                    | 0 of 17     | 0%    |
| After it, right after a compaction summary              | 0 of 5      | 0%    |
| After it, right after a `Stop` hook's hold feedback     | 0 of 7      | 0%    |
| After it, within 1 line of a hold                       | 1 of 21     | 4.8%  |
| After it, 2 to 15 lines after a hold                    | 5 of 69     | 7.2%  |
| After it, with no recent hold                           | 24 of 302   | 7.9%  |
| After it, within 10 lines of a compaction               | 17 of 220   | 7.7%  |
| After it, more than 10 lines after a compaction         | 13 of 172   | 7.6%  |
| After a tool answer: Bash, with Lervo's English context | 29 of 313   | 9.3%  |
| After a tool answer: Bash, without it                   | 1 of 39     | 2.6%  |
| After a tool answer: another tool                       | 0 of 11     | 0%    |

The room's nine main sessions alone hold 343 of the 392 lines, 20 of them English (5.8%). The status line sub-conversation holds 8 of the other 10 English lines, in 25 lines.

From 14:42 to 14:55, 34 of 143 lines were English: 15 in Haru's turn whose earlier messages were never judged (see "Prompts that arrived inside a turn"), 12 in Eren's main session, 6 in Eren's surface audit sub-conversation, and 1 in Noel's.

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

The same transcripts from 13:43 to 14:55 hold 87 prompts. Seven arrived as queued prompts while a turn ran. Three of them (14:09:41, 14:18:54, and 14:45:32) came before the turn had written anything, so no words were lost. Four came after the turn had written words. In each of the four, the next judgment's transcript start equals the byte offset of the queued prompt's line.

| Session                             | Queued prompt | Messages before it, never judged | English among them |
| ----------------------------------- | ------------- | -------------------------------- | ------------------ |
| Haru, `e774ee9b`                    | 14:48:53      | 18 (from 14:36:25)               | 12                 |
| Mira's status line sub-conversation | 14:07:41      | 13                               | 4                  |
| Mira                                | 13:43:57      | 2                                | 1                  |
| Mira                                | 14:11:11      | 4                                | 1                  |

Haru's turn ran from 14:36:20 to 14:54:50 with 28 messages and 80 tool calls. Its only judgment, at 14:54:50, read the messages from 14:49:05 on.

## Holds that named an earlier turn

Entries marked `held` without an `afterHold`: Mira's turn of 14:04:40 and Eren's turns of 14:08:07 and 14:14:06. Each was quoted by the hold of a later turn of the same session (Mira at 14:12:35, Eren at 14:22:22). Every other `held` entry in the copy has an `afterHold`.

## Profiles stored for the 23 rules

On 2026-12-07 at 21:12 UTC, one `lervo knowledge rules enforcement set --from` call stored the profiles of ADR-0743's table for all 23 rules at knowledge version 1494. Lervo recorded them as `lervo`, with the ADR's content hash at that time as evidence (`sha256:5f193cee2b1108968bf1f7dd4e82f54196fb4f43798db62ee6b58cd4e0d3bcb1`). `lervo knowledge rules enforcement --json` then listed a profile for each of the 23.

Each `ci` point names its check as `<workflow path>#<job id>`:

- `045d`: `.github/workflows/commit-convention.yml#commitlint`, the "Validate pull request title" step.
- `6300`: `.github/workflows/code-quality.yml#quality`, which runs ESLint with `lervo-ade-motion/declared-motion`.
- `6342` and `8180`: `.github/workflows/ade.yml#check` (`pnpm ade:check`) and `.github/workflows/ade-review.yml#answers` (`scripts/quality/check-ade-review.mjs`).
- `9e87`: the test file `apps/cli/test/knowledge-git-hooks.test.ts`.

`53ad`, `2996`, `5185`, and `73eb` list `ci` as `no_mechanism`, because the table found no test for them.

The batch stored no denial. It named `tool_call` for `3b62` and `045d`, and `tool_call` and `work_record` for `55bb`, without a check, and `--point` read a point without `=` as one with an empty check. An empty `tool_call` check only delivers the rule, and an empty `work_record` check refuses no move. On 2026-12-08, the store's events and content-addressed objects held `deny github_review`, `deny pull_request_title`, and `deny codex_implementation` in no profile, only in two agent lessons, so these denials were never stored rather than lost later. Since pli_df9187ad, a write refuses a `tool_call` point with no check, a `work_record` point with no denial, and a profile that leaves out a denial the rule holds unless it drops it on purpose ([delivery](../../specifications/knowledge/knowledge-store/delivery.md#each-owner-rules-points)).

Two rules in force had no profile after that write: `efd6` and `f4d0`. The owner stated them after 2026-12-06, before intake placed profiles. The resident's cycle places a profile for a rule in force that has none. That cycle (a20943e4e) shipped in v0.94.0, tagged at 2026-12-07T23:44Z and published at 23:45Z. The first version of this line, written at 21:14Z when v0.93.0 was the latest release, said no release had the cycle. That was true when written and became wrong when the line merged in #1445 at 2026-12-08T00:02Z. On the installed 0.95.1, `lervo knowledge rules show` on 2026-12-08 gives both rules `Enforced at: turn_words (decided by Lervo, 2026-12-08 03:58Z)`, and neither is `no_profile`.
