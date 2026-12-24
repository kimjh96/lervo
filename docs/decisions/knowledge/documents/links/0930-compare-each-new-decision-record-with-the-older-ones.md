# ADR-0930: Compare each new decision record with the older ones

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) (which records a reverse line may name, and that no model is behind it), [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (section 7: what the back-link step may write)
Related: [ADR-0716](../freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (checks at the commit and the turn end), [ADR-0787](../../maintenance/admission/0787-assess-owner-turns-outside-the-foreground-share.md) (calls outside the foreground share), [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md) (the count of missing back links), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (what the knowledge store owns), `pli_49dd3e6ca09982140b644564`, `pli_d57a3293b9df5b2b097f3f6a`

## Context

On 2026-12-24, 60 of this repository's 221 recent decision records were drawn at random and each was compared with the older ones. In 32 of the 60 (53%, 95% interval 41 to 65%) the new record decides something differently from an older record, and neither header says so. No such pair was seen in 27, and 1 is unknown. A second reading doubted 6 pairs; without them the count is 28. The answers came from a model, with a second separate answer for each difference, so the count carries that error.

Every step Lervo has starts from what the author wrote in the header: `Amends:`, `Supersedes:`, or a changed path or command name. Nothing compares what a new record decides with what the older ones decide. When the author leaves the line out, no step can find the pair, and both records stay in force saying different things.

Whether such pairs make agents break decisions is not known; `pli_13150e35` counts that.

## Decision

1. **The resident compares.** For each new decision record it asks three questions. `pick`: from the paths of the older records in force, which at most 8 may differ; records the new one links under `Related:` are added. `judge`: what up to 5 of them say against the new one. `confirm`: the same question for one older record alone, in a new session that is not shown the first answer. A pair differs only when both answers say so and both quoted statements stand in their records word for word. Any other outcome is `same`, `unrelated`, or `unknown`; an unknown pair never counts as agreeing.
2. **A commit asks for it.** The commit gate notes each decision record in the commit with the object the commit holds. Where Lervo's `pre-commit` hook is not installed, the provider hook notes it before the command. The resident answers these requests before its own backlog, so an answer can arrive before the merge.
3. **The agent that wrote the record is told.** The first `Stop` after an answer shows each difference once. Every push and merge shows each difference that still stands, and names the records not compared yet. A comparison that ended without an answer is named in the same places as unknown, with its reason: the new record is too long, older records had no room in the list, a pair got no usable answer, or the older record is not in this checkout. One function decides this for the `Stop`, the push, the merge, and the command. Nothing here refuses a commit, a push, or a merge.
4. **There are three ways to settle a difference:** name the older record in the new record's header, change the new decision, or run `lervo knowledge decisions keep <new record> <older record> --reason <text>` when both can be followed as written. A kept pair returns when either quoted statement changes. An unknown pair has no quoted statements to keep: it is named at each push until the header declares it, the older record leaves force, or the decision merges.
5. **Merged records are compared too,** newest first, whether or not anyone asked. Merged means that the default branch holds the record as it stands: the remote's copy of that branch, or the local one in a repository without a remote. `HEAD` does not say it, because an agent may work on a branch in the main checkout. When an accepted record differs from an older one and neither header says so, the back-link step adds the `Amended by:` line to the older record. It only inserts, it stays inside the delegation's canonical roots, and it can be reverted. The candidate's claim says that two model comparisons found the difference, not that the record declares it. A line someone reverted is not written again.
6. **A record is identified by what it decides.** The hash leaves out the header lines and the record's own number. Accepting a record, marking it amended, or renumbering it at a merge asks nothing again. A change in an older record's decision asks its differing and unknown pairs again.
7. **The rule is general.** It reads the header grammar and the ADR number that the relation web already reads. It names no document, no word list, and no language.

### Budgets

| Lane                      | Calls in a cycle | Calls in a UTC day |
| ------------------------- | ---------------- | ------------------ |
| Requested by a commit     | 3                | 120                |
| Merged, never asked about | 1                | 240                |

The measurement took 286 calls for 60 records: about 4.8 calls and 50,000 tokens for a record. At 240 calls a day, about 900 records take at least 18 days. The calls are admitted outside the foreground share with the purpose `decision_comparison`, on the terms of ADR-0787: one at a time while a turn runs, behind a provider pause, the host's limits, and an upgrade. While such a call runs, other background calls wait for it.

## States, privacy, and failure meaning

- `.lervo/state/decision-comparisons.sqlite`, mode 0600, sits under the evidence root that every worktree shares. It holds requests, one row for each compared record, its pairs with two quoted statements and a reason, kept answers, and the day's call count. It holds no whole record. It is derived from the repository and a model's answers, so it is not Lervo knowledge in the sense of ADR-0687. A request and the answers for a record that never merged are dropped after 30 days.
- A pair is `picked`, `differs_once`, `differs`, `same`, `unrelated`, or `unknown`.
- `provider_call_failed` and `answer_breaks_contract`: the record stays not compared and is asked again after 5 minutes, then twice as long each time, up to a day. `record_too_long`: the record is over 120,000 bytes and is not compared.
- `decision_comparison_unknown`: a comparison ended with a part that has no answer, so whether the records differ there is unknown. The report counts such a record apart from the compared ones.
- `decision_comparison_not_requested`: a commit could not note its records; they are compared after the merge. `decision_comparison_unreadable`: a push or merge could not read the answers, so whether the records differ is unknown. `decision_difference_missing`: `keep` named a pair that was not found to differ.
- `relation_web_stale`: the relation web does not describe `HEAD`, so the cycle compares nothing. A step that throws is `failed` with its message, and the next cycle tries again.
- A state file that is no usable database is started again. Its comparisons are made again, and kept answers are lost, so those pairs are shown once more. `decision_comparison_restarted` says so, with the time, beside the differences and in the command. A file of another version is left alone and refused.
- A store that another process holds is waited for within the step's own limit: 1 second at a commit, and 0.5 seconds at a `Stop`, a push, or a merge. After that the step reports the codes above; a `Stop` stays silent, marks nothing as told, and leaves it to the next one.
- A default branch that cannot be found makes the step `failed` with the command that repairs it. It never falls back to taking a draft for merged.
- No event is added. Each call records its usage with `stage: decision_comparison`.

## Consequences

- An undeclared difference reaches its author without the author having to notice it, and the pairs already merged are worked through.
- A model can be wrong both ways. A missed older record stays unseen, and a wrong difference costs the agent one `keep`. The kept count is shown as the count of possible wrong findings.
- The answer may come after a quick merge. The backlog then finds the pair, and the back-link step writes its line.
- Two new records in one checkout are not compared with each other until they merge. Another part of a pair whose change is already declared is not looked at. Each change to a draft's decision asks again.
- A repository that keeps all its decisions in one file has no record of its own for each decision, so nothing is compared there. `pli_5d5454cec71fc2098f1b1223` covers it.
- A decision committed on the local default branch counts as merged only after it is pushed. Until then it is compared on request, and its line and the backlog wait.
- The `Stop` looks only at the session's own checkout.

## Verification

- `packages/repository-knowledge/test/decision-comparison.test.ts`: answers and their quotes, the decision hash, which older records are listed, when a difference stands, what is unknown, and the report.
- `packages/repository-knowledge-runtime/test/decision-comparison-step.test.ts`: the order of questions, budgets, admission, retries, requests, what counts as merged, the inserted line, and the worker cycle.
- `apps/cli/test/decision-comparison-checkout.test.ts`: the commit, the `Stop`, the push and the merge, a store another process holds, and the command.
- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: the admission purpose.
- After the release is installed, records written since then are drawn and counted by the same method as the 53%. The count, its 95% interval, the kept pairs, and the tokens are recorded on `pli_49dd3e6ca09982140b644564`. Until then the effect is not known.
