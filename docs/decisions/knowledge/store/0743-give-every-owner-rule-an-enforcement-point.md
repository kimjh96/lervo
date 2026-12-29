# ADR-0743: Give every owner rule an enforcement point

Status: `accepted` (2026-12-08)
Decision date: 2026-12-06
Amended by: ADR-0757 (daily report), ADR-0785 (point results), ADR-0808 (retired denials), ADR-0852
Amends: [ADR-0738](turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (which rules the turn judge reads), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (enforcement points)
Amended by: [ADR-0769](0769-place-an-owner-rules-enforcement-outside-the-foreground-share.md), [ADR-0945](turn-judgment/0945-count-what-both-paths-sent-back-and-what-followed.md), [ADR-0968](turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md), [ADR-1068](../documents/capture/1068-review-the-rules-in-force-and-end-what-is-over.md)
Related: [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md), [ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md), [ADR-0733](0733-place-a-new-owner-rule-outside-the-foreground-share.md), [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [owner rule turn judge coverage](../../../evidence/quality/owner-rule-turn-judge-coverage.md)

## Context

CLI 0.90.0 shipped the turn judge of ADR-0738 (#1299). At each turn's first `Stop`, a judgment and an independent check decide each owner rule as `kept`, `violated`, or `not_judgeable` from the turn's own words. A confirmed violation holds the turn once.

The figures come from a copy of the host-private judgment record and the project's Claude transcripts for 13:43 to 14:31 UTC on 2026-12-06: 64 turns, 62 judged and 2 `unchecked`. The [enforcement baseline](../../../evidence/quality/owner-rule-enforcement-baseline.md) has the tables.

### Most rules are not judged by most turns

Counted over all rules for the hour from 13:42 to 14:42, 68 turns gave 859 rule results: 660 `not_judgeable`, 164 `kept`, 13 `violated`, 20 `cleared`, and 2 `unchecked`. About three in four answers (76.8%) checked nothing.

Of 23 rules, `c57d` alone was judged in every turn it reached. `f6e5` was `not_judgeable` in 17 of 62 turns, `5a63` in 36, and `5a3a` in 26 of 39. Five rules (`2996`, `5185`, `73eb`, `7f11`, `9e87`) were `not_judgeable` in all 62 turns. `0336` was in 59 and `d7e1` in 61. The six ADE rules reached only 6 turns and were `not_judgeable` in each. `4506` reached none.

A judge that reads only a turn's words cannot see a product's state, a pull request title, or a review. The [coverage page](../../../evidence/quality/owner-rule-turn-judge-coverage.md) already said so for 11 rules. Each `not_judgeable` answer costs tokens and checks nothing. Nothing tells the owner which rules no turn checks.

### Some rules already have a check that holds

- `045d`: the pull request title job in `.github/workflows/commit-convention.yml`.
- `6300`: the ESLint motion rule in `scripts/quality/lib/eslint-ade-motion-rule.mjs`.
- The ADE rules, in part: `pnpm ade:check` in the ADE workflow and `scripts/quality/check-ade-review.mjs`.
- `9e87`: `apps/cli/test/knowledge-git-hooks.test.ts`.
- `5a63`: the `Stop` name check of pli_e3e1ed02.

No record ties these checks to the rules they enforce. A rule with no check is not told apart from a rule with one.

## Decision

### Every rule records where it is enforced

Each active owner rule gets an `enforcement` profile in the Lervo store, beside its scope. The profile lists one or more points. Each point names what it checks and what a breach does.

| Point         | Where it looks                                                              | What a breach does                                                        |
| ------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `turn_words`  | The turn's own words, judged at `Stop` (ADR-0738), and the line check below | Holds the turn once; the line check of ADR-0744 denies the next tool call |
| `tool_call`   | The command or tool input at `PreToolUse`                                   | Denies the call with the reason                                           |
| `work_record` | A `lervo work` move                                                         | Refuses the move with the reason                                          |
| `review`      | The reviewer's call for a change under the rule's path scope                | The reviewer judges the rule; a breach is a `problem` verdict             |
| `ci`          | A named required check on the pull request                                  | The check fails and the merge waits                                       |
| `none`        | Nothing                                                                     | Nothing; the reason is shown to the owner                                 |

A `none` profile carries one reason: `permission` (the rule allows something, so nothing can break it), `policy` (an operating choice with no agent action to check), or `no_mechanism` (the rule can be broken, but no point implements a check yet). A `ci` point names the workflow job or test file. Otherwise it is `no_mechanism`.

`lervo knowledge rules show <rule-id>` prints the profile under "Where it applies". `lervo knowledge rules enforcement` lists every rule with its points.

### The 23 rules of 2026-12-06

| Rule                                   | Points                     | Check                                                                                                                                                                           | On breach                              |
| -------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `c57d` language                        | `turn_words`               | Each line of the agent's words                                                                                                                                                  | Hold at `Stop`; line check from step 2 |
| `f6e5` reconcile                       | `turn_words`               | Open work named by the turn's context                                                                                                                                           | Hold at `Stop`                         |
| `5a63` hand-overs                      | `turn_words`               | The existing `Stop` name check, and the judge                                                                                                                                   | Hold at `Stop`                         |
| `47f8` agents mention each other       | `turn_words`               | The turn's words                                                                                                                                                                | Hold at `Stop`                         |
| `71ba` no silent pass                  | `turn_words`, `review`     | Claims of checks in the turn; reviews of Lervo checks                                                                                                                           | Hold; `problem` verdict                |
| `5a3a` root causes                     | `turn_words`, `review`     | The turn that assigns or reports a fix; the reviewer's call carries the cause sentence and the reviewer judges whether the cause is gone                                        | Hold at `Stop`; `problem` verdict      |
| `55bb` Claude implements               | `work_record`, `tool_call` | `lervo work assign` without `--reviews` to an agent whose registry provider is `codex`; a command that runs the `codex` program delivers the rule and the judge reads that turn | Refused move; hold at `Stop`           |
| `3b62` reviews in records              | `tool_call`                | `gh pr review`, `gh pr comment`, and `gh api` posts to review or comment endpoints                                                                                              | Denied call                            |
| `045d` pull request titles             | `tool_call`, `ci`          | The title of `gh pr create` or `gh pr edit`, through the commit convention parser; the title job                                                                                | Denied call; failed check              |
| `7f11` leave `~/orca`                  | `tool_call`, `review`      | A command or write under `~/orca`; reviews of paths that name it                                                                                                                | Denied call; `problem` verdict         |
| `4506` batch releases                  | `tool_call`, `turn_words`  | A `release` action as ADR-0729 classifies it delivers the rule; the judge reads that turn                                                                                       | Hold at `Stop`                         |
| `9e87` user-owned git hooks            | `ci`                       | `apps/cli/test/knowledge-git-hooks.test.ts`                                                                                                                                     | Failed check                           |
| `6300` disclosure motion               | `ci`, `review`             | The motion ESLint rule; ADE reviews                                                                                                                                             | Failed check; `problem` verdict        |
| `6342`, `8180` craft and design system | `ci`, `review`             | `pnpm ade:check`, `check-ade-review.mjs`; ADE reviews                                                                                                                           | Failed check; `problem` verdict        |
| `53ad` sidebar footer                  | `review`                   | ADE reviews; no test names the wording (`no_mechanism` for `ci`)                                                                                                                | `problem` verdict                      |
| `5793` ADE uses the core               | `review`                   | ADE design and review                                                                                                                                                           | `problem` verdict                      |
| `2996` maintenance agents by origin    | `review`                   | Reviews under its scope; no test found that asserts the team view hides them                                                                                                    | `problem` verdict                      |
| `5185` compact context only            | `review`                   | Reviews under its scope; no test found                                                                                                                                          | `problem` verdict                      |
| `73eb` store location                  | `review`                   | Reviews under its scope; no test found                                                                                                                                          | `problem` verdict                      |
| `d7e1` one Mac host                    | `review`                   | Reviews of designs that add cross-host exchange                                                                                                                                 | `problem` verdict                      |
| `0336` background watch                | `none` (`permission`)      |                                                                                                                                                                                 |                                        |
| `99b0` daily ADE use                   | `none` (`policy`)          |                                                                                                                                                                                 |                                        |

A `review` point alone means no machine check. A product rule without a test shows `ci: no_mechanism` in the report until a test names it. Adding those tests is follow-up work, one record per rule. This ADR does not write them.

### New rules get a profile at intake

Intake derives the profile the way [ADR-0732](0732-place-an-owner-rules-scope-where-the-rule-is-written.md) derives scope: a proposal call, then an independent check. Both run outside the foreground share, as [ADR-0733](0733-place-a-new-owner-rule-outside-the-foreground-share.md) places intake. The proposal chooses only from the points Lervo implements, and from the `ci` checks the repository's workflows run. A point the check rejects is dropped. A rule left with no point is `none` with its reason. The owner is told the profile after the fact, with its undo, as for scope.

### The turn judge reads only the rules it can see

At `Stop`, the judge receives six rules in every turn: `c57d`, `f6e5`, `5a63`, `47f8`, `71ba`, and `5a3a`. Five more (`045d`, `3b62`, `7f11`, `4506`, `55bb`) go to it only in a turn where their `tool_call` point delivered them. The other 12 have only `work_record`, `review`, `ci`, or `none` points and are no longer sent. In the window above, 11 rules were `not_judgeable` in every turn that received them; 10 of those are among the 12, and `7f11`, which names no narrower scope, is now sent only in a turn that made a call or a write. This answers the 660 empty answers: a rule the judge cannot see is checked at its own point or listed as unchecked below, instead of being asked about in every turn.

### Rules no point checks are shown to the owner

The attention report shows one `owner_rule_unenforced` item per repository while any rule's profile is `none` with reason `no_mechanism`, or has `review` as its only point. It lists each such rule and its reason. It is non-blocking, `actionOwner: owner`, and `requiresUserAction: false`. A `permission` or `policy` rule is in the daily report but raises no item.

### A daily report per rule

`lervo knowledge rules report [--day <date>] [--json]` prints a row per rule for a UTC day, with its points and, per point:

- checked, kept, violated, `not_judgeable`, and unchecked counts;
- the agents at step 2 or 3 of [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md);
- for `none`, the reason.

The resident writes the previous day's report daily to `.lervo/state/knowledge/rule-reports/<date>.json`. ADR-0785 counts the `review`, `ci`, and `work_record` results, ADR-0945 the send-backs.

## Rejected alternatives

- **Send every rule to the turn judge.** That is the current state: 11 rules were `not_judgeable` in every turn that received them, and each still cost tokens.
- **Leave the rules with no turn point to reviews, unrecorded.** That is also the current state: nothing shows which rules no point checks, so the owner cannot tell a kept rule from an unchecked one.

## Consequences

- A `review` point depends on the reviewer. Its counts come only from verdicts that name the rule.
- A product rule without a test stays `ci: no_mechanism` and shows in `owner_rule_unenforced` until a test names it.
- The delivery specification's enforcement points, the attention report contract (`owner_rule_unenforced`), and the coverage page change with the implementation.

## Verification

- Profiles: `lervo knowledge rules enforcement` lists all 23 rules with the points above. Every `none` has a reason.
- Points: a test per point. A `gh pr review` is denied for `3b62`; a non-conventional `gh pr create --title` is denied for `045d`; a `lervo work assign` without `--reviews` to a `codex` agent is refused for `55bb`, and a `codex` command delivers it; the reviewer's call for a `5a3a` record carries its cause sentence.
- The judge: a test that a rule with only `review` points is not sent at `Stop`.
- Report: `lervo knowledge rules report` for 2026-12-06, read from a copy of that day's judgment record, matches the per-rule table of the [enforcement baseline](../../../evidence/quality/owner-rule-enforcement-baseline.md).
- In use: one day after install, the report shows per-rule counts at each point, and every rule without a point has its reason in the report.
