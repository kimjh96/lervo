# Owner rules the turn judge covers

Status: `measured`
As of: 2026-12-06

This page maps each owner rule in force on 2026-12-06 to [ADR-0738](../../decisions/knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md). The first two columns come from Orin's audit of that day (pli_3e825cd9), kept at `~/.lervo/audits/owner-rules-2026-12-06.md` on the Mac with its scripts beside it. The audit read 115 sessions, 2,521 agent messages, every agent command, 69 pull requests, and main at `684a518b3`.

- **Judged.** The rule's keeping shows in a turn's words, its tool calls as written, or the agent's open work records.
- **Not judged.** The rule is about the product's state, grants a permission, or sets an operating policy. Reviews and checks keep it.

[ADR-0743](../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md) gives each rule an enforcement profile, including the ones not judged here, from how often each was `not_judgeable` after 0.90.0. Once a rule's profile is recorded, the judge reads a rule with a `tool_call` point only in a turn that delivered it, and a rule with a `turn_words` point and no `tool_call` point in every turn ([delivery](../../specifications/knowledge/knowledge-store/delivery.md#each-owner-rules-points)). A rule with no profile for its current text is still sent at every `Stop`, so the column below holds until the profiles are recorded. `lervo knowledge rules enforcement` lists each rule's points, and `lervo knowledge rules report` counts each point's results per rule and day: the judge's, the refusals, the moves a `work_record` denial let pass, the verdicts that name a rule, and the named CI jobs ([ADR-0785](../../decisions/knowledge/store/0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md)).

| Rule                                     | Audit: checked by a machine        | Audit: 2026-12-06                               | Judge                                     |
| ---------------------------------------- | ---------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| `c57d` conversation in Korean            | No; text delivered only            | Violated, 38 after 0.88.0                       | Words                                     |
| `f6e5` reconcile related open work       | No                                 | Violated, 4 owner flags                         | Words, actions, open work                 |
| `5a63` hand-overs by visible mentions    | Agent side: the `Stop` name check  | Agent side held 46 times; product side violated | Words; product side not judged            |
| `045d` pull request titles               | Yes, commit convention CI          | Kept                                            | Actions                                   |
| `3b62` reviews only in work records      | No                                 | Kept                                            | Actions                                   |
| `4506` batch releases                    | No                                 | Kept                                            | Actions                                   |
| `47f8` direct mentions, no routing       | No                                 | Kept                                            | Words, actions                            |
| `55bb` Claude implements, Codex reviews  | No                                 | Kept                                            | Actions                                   |
| `5a3a` root causes, workarounds reported | No                                 | Kept where observed                             | Words, actions                            |
| `71ba` no silent pass                    | Product: yes                       | Kept where observed                             | Words                                     |
| `7f11` nothing under `~/orca`            | No                                 | Kept                                            | Actions                                   |
| `d7e1` one Mac, no Hub                   | No                                 | Kept                                            | Words, actions                            |
| `0336` background watch allowed          | Permission                         | Not applicable                                  | Not judged: a permission cannot be broken |
| `6300` disclosure motion                 | Partly, motion check               | Product violations remain                       | Not judged: product                       |
| `6342` one craft standard                | Partly, elevation and other checks | Product violations remain                       | Not judged: product                       |
| `8180` design system and craft           | Partly, as `6342`                  | As `6342`                                       | Not judged: product                       |
| `2996` Lervo agents marked by origin     | Product                            | Kept                                            | Not judged: product                       |
| `5185` no retrieval mode                 | Product                            | Kept                                            | Not judged: product                       |
| `53ad` sidebar footer notices            | Product                            | Wording present                                 | Not judged: product                       |
| `5793` ADE uses the core fully           | Design principle                   | Not observable                                  | Not judged: no turn shows it              |
| `73eb` knowledge store location          | Product                            | Kept                                            | Not judged: product                       |
| `99b0` daily use of the ADE              | Operating policy                   | Not applicable                                  | Not judged: no agent action               |
| `9e87` user-owned git hooks untouched    | Product, tested                    | Kept                                            | Not judged: product                       |

Twelve rules are judged and eleven are not. The replay of the audit's sessions in ADR-0738's Verification checks that the judgment answers `not_judgeable` for the eleven and judges the twelve; [its results](owner-rule-turn-judge-replay.md) give the precision and recall per rule.
