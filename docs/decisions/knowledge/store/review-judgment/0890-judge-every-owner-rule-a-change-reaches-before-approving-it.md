# ADR-0890: Judge every owner rule a change reaches before approving it

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0785](../0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md) ("review: a verdict names the rules it judged"), [work commands](../../../../specifications/knowledge/work-records/commands.md) (a verdict's rules), [approvals](../../../../specifications/knowledge/work-records/approvals.md) (what the requester's call says), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (review results, the daily report), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (deriving scope: confidence and the check)
Related: [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md), owner rules `rule_9936d27281e12b4a2528e9f9`, `rule_26281f8c0532b97305b79591`, `rule_aef224f32b419f422573acf9`, and `rule_71ba2fb394f82b0827829cd2`

## Context

Three owner rules forbid patching symptoms, hardcoding values, and listing cases one by one. Their check is the `review` point, so a change breaks them unseen unless its reviewer looks. ADR-0785 let a verdict name the rules it judged, but asked for none: "A verdict that names no rule reads no rule." On 2026-12-21, 16 review verdicts were given and none named a rule. The requester's call said only that the reviewer approved, so an approval that looked at no rule and one that looked at all of them read the same (pli_5d10a3ce).

The cause is that nothing connected a change to the rules it reaches. The reviewer had to know which rules applied, and leaving them out cost nothing.

## Decision

### An approval of a commit judges every rule the change reaches

`lervo work done --approve --commit <sha>` is refused with `work_rules_unjudged` until the verdict judges each rule in force that has a `review` point and whose scope reaches the change. The refusal lists each missing rule with its title and check text.

- **The change.** What the commit adds to `main` since it branched off; for a commit already on `main`, what the merge that brought it added up to that commit, or the commit's own step. `main` is the remote's copy as last fetched, else the local branch; with neither, the whole tree is the change. Both names of a renamed file count.
- **Reach.** The rule's own scope against the change's paths, by the match that delivers the rule to a write. The author's role and phase are unknown, and unknown never excludes a rule. A rule with no path scope reaches every change.
- **An answer.** `--rule-kept <rule-id>=<path>:<line>` names the line of a changed file that shows the rule kept. `--rule-untouched <rule-id>` says nothing in the change is the rule's subject. `--rule-unknown <rule-id>=<why>` says the reviewer could not tell, and why, in one line of at most 300 characters. An approval may carry it: the rule was judged, and the requester reads that the answer is open.

`--problem`, and an approval that names no commit, judge only the rules they name. `--rule-violated <rule-id>[=<path>:<line>]` goes with `--problem` alone.

### Evidence is checked for being there, not for being right

The path must be one the change touches and the line must exist in the file at the commit, or before it when the change removes the file; otherwise the verdict is refused with `work_rule_evidence_invalid`. Lervo does not judge whether the line shows what the reviewer says.

### What cannot be read refuses the verdict

Rules that do not read refuse it with `work_rule_unreadable`, and a change or file Git does not show with `work_review_change_unreadable`. Nothing is written in either case.

### The requester sees what was judged

Each answer is recorded once the verdict is written, as a `review` result of ADR-0785 with the new outcomes `untouched` and `unknown`, where given `evidence` of at most 1,000 characters, and for `unknown` its `reason`. The call that brings the verdict back names each kept and violated rule with its line, counts the rules not touched, and names each unknown rule with its reason; or it says "none recorded", or "unknown" when the day's record does not read. The daily report counts `untouched` and `unknown` beside `kept` and `violated`. The work record's own schema does not change.

### A rule about one surface gets its scope

A rule without a path scope reaches every change, so a reviewer of a CLI change was asked about the interface. Twelve rules about how Lervo shows things had no scope because their derivation stayed unsure. Asked why, it named three causes in its own instructions, and each is fixed there:

- The proposal lowered its confidence when a second area might also be governed. Now such an area is decided by whether the rule's words describe work it does, and confidence stays about the rule's main work.
- The check refused documents that specify the governed work, which the proposal is told to list as paths.
- The check asked for an action next to paths, which the proposal is told never to give.

No rule is listed in code and no scope is written by hand. The changed instructions are new inputs, so each unsure rule is derived again once 7 days have passed since its last attempt.

## What was measured

A model judged past changes from their diff against the rules' text, as a stand-in for a reviewer who must answer each rule. Two reviewers labelled the changes separately, and the 33 on which they agreed were used: 20 patches and 13 sound changes. Each setting ran once, on 2026-12-22.

| Setting                                         | Patches caught (of 20) | Missed | Not judged (patch / sound) | Sound changes flagged (of 13) | Tokens    |
| ----------------------------------------------- | ---------------------- | ------ | -------------------------- | ----------------------------- | --------- |
| No rule judged, as before                       | 0                      | 20     | 0 / 0                      | 0                             | 0         |
| Three rules, code only                          | 10                     | 10     | 0 / 0                      | 4                             | 813,294   |
| Three rules, with documents and commit text     | 10                     | 10     | 0 / 0                      | 5                             | 972,980   |
| Three rules, code only, faster model            | 12                     | 7      | 1 / 1                      | 7                             | 886,343   |
| Three rules, with 14 days of the files' history | 10                     | 10     | 0 / 0                      | 4                             | 1,479,318 |
| Four rules, with check text and history         | 10                     | 10     | 0 / 0                      | 4                             | 1,508,986 |

- All 7 changes that grew a list of command forms were caught in every setting. The 9 scroll corrections were all missed in the four settings of the stronger model; the faster one caught 2. #2008 was caught in none.
- In the four-rule setting the missed patches were answered "kept" or "untouched" for every rule. A reviewer can give the same answers, so this decision makes the question asked and the answer visible. It does not make the answer right.
- The last two settings were chosen after seeing the first results, so they explore and prove nothing. The labels have limits too: some changes had been reviewed by the labellers, two large ones were read in part, and both had been told that #2008 and the scroll corrections were patches.
- An approval that must answer every rule at once, about 38 for a change outside the ADE, was not measured with a model.

### One reviewer, one real change

Nari judged #2051 (`42abe2a7c`, 19 files, nothing of the interface) by this command on 2026-12-22. It reached 36 rules, 34 of them without a path scope. Nari kept 12 with a line, found 21 not touched and 2 violated, and could not check 1, which had no answer then and is why `--rule-unknown` exists. Choosing the answers took 35 seconds, without the time to read the code. The interface rules were passed over by their titles alone. An approval with every rule `untouched`, and one with line 1 of the same unrelated file for every rule, were both accepted.

No model judges a verdict in this decision: these results do not support one.

## Rejected alternatives

- **Ask only for the three rules.** The list would live in code and grow by one for each rule that is missed. The enforcement profile already says which rules review holds.
- **Let an approval leave rules out and show them as unknown.** That is what happened on 2026-12-21: leaving them out costs nothing, so all are left out.
- **Have a model give the verdict on each rule.** It missed half the patches and flagged 4 to 7 of 13 sound changes.
- **Store the answers on the work record.** It needs a new event schema and repeats what the point results hold.

### Deriving the scopes again

The twelve rules were derived with the old instructions once and with the new ones twice on 2026-12-22, by the background model of this host, without writing any result.

| Instructions    | Derived | Unsure |
| --------------- | ------- | ------ |
| Old             | 1 of 12 | 11     |
| New, first run  | 6 of 12 | 6      |
| New, second run | 5 of 12 | 7      |

Four rules were derived in both new runs and seven in at least one. No derived scope of the twelve reached a file of #2051. Five stayed unsure in both runs because their words leave open which surface they govern, such as whether a rule about failures also covers the CLI. They keep reaching every change.

Two rules that already had a scope were derived again for comparison: one was derived in one of two runs, the other in neither. They were not run with the old instructions, so whether the new ones caused it is unknown. A derived scope is not derived again when the instructions change, so neither loses the scope it has.

## Consequences

- A reviewer answers about 38 rules for a change outside the ADE, because interface rules without a path scope reach every change. The changed instructions narrow some of them once the resident derives them again; until then the count stays.
- Many answers at once invite empty ones. The requester's call groups kept rules by their line, so one line given for many rules shows. The daily report shows `untouched` per rule, so a rule always answered that way can be seen.
- An approval with 38 answers writes about 19 KB, so the day's 4 MiB record holds about 200 of them. Past that, results are not recorded and the answer to the move says how many.
- Only `main` is read as the default branch, and only as last fetched. A stale copy makes the change look larger, so more rules may be asked for.
- Lervo does not stop `gh pr merge` on a pull request nobody approved. This check holds the approval, not the merge.

## Verification

- `packages/repository-knowledge/test/knowledge-rule-review.test.ts`: which rules have a `review` point and which reach a change.
- `apps/cli/test/work-review-change.test.ts`: the change of an open branch, a landed merge, a direct commit, and a first commit, and Git failures, against real repositories.
- `apps/cli/test/work-rule-point-results.test.ts` and `apps/cli/test/work-command-rule-refusal.test.ts`: each refusal, the evidence check, and nothing written on a refusal.
- `apps/cli/test/work-review-rule-words.test.ts` and `apps/cli/test/work-call-review-rules.test.ts`: what the requester's call says, with none recorded and an unreadable record.
- `packages/repository-knowledge-runtime/test/owner-rule-day-report.test.ts` and `owner-rule-point-results.test.ts`: the `untouched` and `unknown` counts, stored evidence, and an unknown result without its reason.
- Not yet done: one installed day, and a measurement on changes nobody used to choose a setting.
