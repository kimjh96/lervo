# Owner rule enforcement baseline after the turn judge

Status: `measured`
As of: 2026-12-06

This page holds the figures behind [ADR-0743](../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md) and [ADR-0744](../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md). They come from a copy of the host-private judgment record `.lervo/state/knowledge/turn-judgments.json` and from the room agents' Claude transcripts on the Mac. The window is 13:43 to 14:31 UTC on 2026-12-06, after CLI 0.90.0 shipped the turn judge of ADR-0738: 64 turns, 62 judged and 2 `unchecked`.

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

Each row counts the agents' own text lines in Korean conversations. "The judge" is CLI 0.90.0, in use from 13:43.

| Lines                                                      | English    | Rate  |
| ---------------------------------------------------------- | ---------- | ----- |
| Before the judge shipped (08:58 to 13:43)                  | 208 of 765 | 27.2% |
| After it (13:43 onward)                                    | 17 of 297  | 5.7%  |
| After it, right after a tool answer, judged turns only     | 18 of 291  | 6.2%  |
| After it, right after a user message                       | 0 of 16    | 0%    |
| After it, 2 to 15 lines after a hold                       | 4 of 62    | 6.5%  |
| After it, with no recent hold                              | 12 of 217  | 5.5%  |
| After it, within 10 lines of a compaction                  | 9 of 173   | 5.2%  |
| After it, more than 10 lines after a compaction            | 8 of 124   | 6.5%  |
| After it, after a Bash answer with Lervo's English context | 16 of 230  | 7.0%  |
| After it, after a Bash answer without it                   | 1 of 39    | 2.6%  |
