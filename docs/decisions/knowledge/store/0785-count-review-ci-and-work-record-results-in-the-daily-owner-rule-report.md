# ADR-0785: Count review, ci, and work_record results in the daily owner rule report

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) ("A daily report per rule"), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (refusing a denied move, the daily report), [work commands](../../../specifications/knowledge/work-records/commands.md) (`lervo work done`)
Amended by: [ADR-0962](../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) (the resident reads the runs outside its cycle and keeps them; each unknown carries a code)
Related: [ADR-0757](turn-judgment/0757-refuse-to-write-over-a-turn-judgment-record-that-cannot-be-read.md), owner rule `rule_71ba2fb394f82b0827829cd2`, [owner rule turn judge coverage](../../../evidence/quality/owner-rule-turn-judge-coverage.md)

## Context

ADR-0743 gave each owner rule its enforcement points: `turn_words`, `tool_call`, `work_record`, `review`, and `ci`. Its daily report counted only what Lervo recorded. Before this decision, that was the turn judge's results for `turn_words`, the calls a `tool_call` denial refused, and the moves a `work_record` denial refused. A `review` point and a `ci` point each showed "not recorded by Lervo" with its check. A `work_record` point showed only refusals.

ADR-0743 moved 12 of the 23 rules of 2026-12-06 off the turn judge because their only points are `work_record`, `review`, `ci`, or `none`. For those rules the report showed no kept or violated count at all. A rule that was kept and a rule that nothing checked looked the same, which is the problem ADR-0743 set out to remove (pli_492d6bd9).

The cause: Lervo wrote a point result only when it refused something, so the points that judge rather than refuse left nothing for the report to count.

## Decision

Each of the three points records its results in the point result record that already holds refusals: `.lervo/state/knowledge/rule-point-results/<date>.jsonl` under the main checkout, kept for the newest 8 days, at most 4 MiB per day. An outcome is `refused`, `kept`, or `violated`.

### A result may name its subject

A result may carry `subject`, 1 to 200 characters, that names what it judged. The reader keeps one result per rule, point, and subject, the last one written, so a verdict given again or a CI job read twice counts once. A result without a subject, such as a refusal, always counts.

### work_record: a move a denial checked and let pass keeps the rule

`deny codex_implementation` checks every move that gives work other than a review. A move it checks and lets pass keeps each rule whose `work_record` point names that denial. The `kept` result is recorded only after the move is written, so a move that is refused, fails, or starts over counts nothing. It carries the caller's provider, session digest, and agent ID, never the title or the receiver.

A move that some denial could refuse is still refused when the rules cannot be read (ADR-0743). A move that is checked but that no denial could refuse, such as Claude work in a conversation that runs on Claude, passes when the rules cannot be read. Its answer then says that no rule counts it as kept: only the count is lost, never the check. A result that cannot be recorded leaves the move standing, and the answer says how many results the day's report does not count.

### review: a verdict names the rules it judged

`lervo work done --approve` and `--problem <reason>` take `--rule-kept <rule-id>` and `--rule-violated <rule-id>`, each repeatable. Each named rule is recorded as a `review` result, with the subject `work:<item ID>@<commit or none>`. The command refuses the line before anything changes, in these cases:

- `work_usage`: the options are given without a verdict, an approval names a violated rule, an ID is not a rule ID, or one rule is named both kept and violated.
- `work_rule_unreadable`: the rules in force cannot be read, since Lervo cannot tell whether the named rules have a `review` point (owner rule `rule_71ba2fb394f82b0827829cd2`).
- `work_rule_not_reviewed`: a named rule is not in force with a `review` point.

The results are recorded after the verdict is written. A verdict that names no rule reads no rule.

### ci: the resident reads the named jobs before it writes the day's report

[ADR-0962](../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) changes when the runs are read, what a failed read does, and how a workflow with more than 1000 runs is read. What counts as a result is as written here.

A `ci` check names jobs as `<workflow path>#<job id>`. Before the resident writes a day's report, it reads, through `gh`, the runs of each named workflow created on that day or the day before, and every job of those runs. A job counts when it finished on that UTC day under the name the workflow gives it, or under a matrix instance of that name (`<name> (`). `success` is `kept` and `failure` is `violated`. A skipped, cancelled, or running job says nothing about the rule. Each result carries the subject `ci:<run ID>/<job ID>` and no agent.

The read is all or nothing. It is `unreadable` with a reason when any of these happens:

- the repository's workflows cannot be listed or read;
- the day's point results cannot be read;
- `gh` fails, and only that it failed is kept, since its own words can name a credential;
- a workflow has more than 1000 runs in the range;
- a result cannot be recorded.

The report then shows each `ci` count as unknown and gives the reason, never zero. A check that names no workflow job, such as a test file, shows that Lervo reads no result for it. The read happens only when the judgment record reads ([ADR-0757](turn-judgment/0757-refuse-to-write-over-a-turn-judgment-record-that-cannot-be-read.md)), and only for the rules in force. A read that throws is `unreadable` with "the CI read failed".

A named job the repository's workflows no longer run, because it was renamed or removed after the point was placed, has no name to match on the forge, so none of its results is read. The read lists it as unresolved, and each `ci` point that names it shows unknown counts with "CI jobs not read: the repository's workflows no longer run <reference>", never zero. A point that names one such job and one job still run is unknown as a whole, since a partial count would read as the whole. The jobs still run are read as before for the other points.

### The report counts every point

Each row shows, per point:

- `turn_words`: the turn judge's counts, as before;
- `tool_call` with a denial: refused, with "allowed calls are not counted";
- `work_record` with a denial: refused and kept;
- `review`: kept and violated, counting the verdicts that name the rule;
- `ci`: kept and violated, or unknown with the reason.

When the day's results do not read, each count from them is unknown, never zero. The JSON report adds `ci`, which is how the jobs were read: `{"status": "read", "results": N, "unresolved": [...]}` or `{"status": "unreadable", "reason": ...}`.

## Rejected alternatives

- **Count every allowed call as kept for a `tool_call` denial.** Nearly every call is allowed. The count would show the number of calls, not whether a rule was kept.
- **Read CI each time the report is printed.** The report would depend on GitHub and on when it was read. The resident reads once and records, so the written report and a later print agree.
- **Let a reviewer's free text name the rules.** Lervo could not tell a judgment from a mention. Only rules named by ID, checked to be in force with a `review` point, count.

## Consequences

- A `review` count depends on reviewers naming the rules they judged. A verdict that names none adds nothing.
- The resident's daily cycle now calls GitHub for each workflow a rule's `ci` point names, about one call per workflow plus one per run. On 2026-12-25 that was 1,894 runs and 47 minutes inside one cycle, which is why [ADR-0962](../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) moved the calls out of it.
- The read stays inside the forge boundary that [ADR-0700](../../coordination/work-records/0700-call-agents-only-when-work-changes.md) and the no-forge test hold: like `host-follow`, it is a resident observation, run only by the daily report step. No work record, turn, or memory reads it or waits for it. The no-forge test names this one module as allowed; since [ADR-0962](../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) that module is `packages/repository-knowledge-runtime/src/owner-rule-ci-forge.ts`.
- Runs are read from the day before the report's day. A job that finished on the day in a run created two or more days earlier, such as a rerun of an old run, is not counted.
- It has not been checked against GitHub whether `gh api .../actions/workflows/<file name>/runs` resolves each named workflow by its file name, or whether the forge's job names match the names the workflows give. Both are checked the first day after install.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-ci-results.test.ts`: the day boundary, matrix instances, skipped and cancelled jobs, no second record of the same result, every unreadable case, and a job the workflows no longer run left unread on its point. The `gh` arguments are now in `packages/repository-knowledge-runtime/test/owner-rule-ci-forge.test.ts`.
- `apps/cli/test/no-forge.test.ts`: this module is the only one of the daily report that may ask the forge.
- `packages/repository-knowledge-runtime/test/owner-rule-day-report.test.ts`: per-point counts, unknown counts, and the cycle that settles CI before it reads the store and never when the judgment record does not read.
- `apps/cli/test/work-command-rule-refusal.test.ts`, `apps/cli/test/work-rule-point-results.test.ts`, `apps/cli/test/work-rule-move-refusal.test.ts`, and `apps/cli/test/workspace-start-work.test.ts`: `kept` recorded only after the move is written, the verdict refusals, and review results.
- In use: one day after install, `lervo knowledge rules report` shows `review`, `ci`, and `work_record` counts beside `turn_words`, or the reason a `ci` count is unknown.
