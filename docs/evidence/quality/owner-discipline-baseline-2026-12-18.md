# Owner discipline baseline: rules, agent instructions, knowledge use, and convergence

As of: 2026-12-19
Task base: `332826aaa`
Status: read-only trace on the Mac with installed CLI 0.102.12; no fix measured yet

## Scope

This records the evidence behind [ADR-0852](../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) for the four records under `pli_556fdc15ffb9808ba66f8822`. Every figure comes from files on this Mac, read without writing. Times are UTC. The window is 2026-12-18 unless a row says otherwise. Code lines are on `origin/main` at `332826aaa`.

Sources:

- Turn judgments: `/Users/jonghyeok/Lervo/lervo/.lervo/state/knowledge/turn-judgments.json` (2,426 entries, oldest 2026-12-12) and the day report `rule-reports/2026-12-18.json` beside it.
- Resident runs: `~/Library/Logs/Lervo/knowledge-host.log` and `.log.1`.
- Events: `/Users/jonghyeok/Lervo/lervo/.lervo/data/events.sqlite`.
- Foreground share: `~/.lervo/state/knowledge-provider-admission/admission.sqlite`, table `foreground_share_classes`.
- Health and link web: `.lervo/state/repository-health.json`, `repository-health-appearance.json`, and `link-web.json` in the same repository.
- Memory canon checks: `.lervo/state/knowledge/agent-memory/canon-checks.json`.

## Owner rule checks

| UTC day             | Turns | Judged | Unchecked or unjudged | `timeout` | `check_unfinished` | `hook_ended` |
| ------------------- | ----- | ------ | --------------------- | --------- | ------------------ | ------------ |
| 2026-12-18          | 672   | 369    | 303                   | 190       | 106                | 7            |
| 2026-12-19 to 08:48 | 248   | 141    | 107                   | 67        | 37                 | 3            |

- The `Stop` judgment has about 22 seconds: the smaller of 30 and 25 seconds, less a 3-second margin (`apps/cli/src/turn-judgment-stop.ts:29-41`, `apps/cli/src/terminal-hook-budget.ts:26`). Judged turns took a median of 14.5 seconds (p90 20.2). Turns that ended `timeout` or `check_unfinished` ended at a median of 21.8 seconds, which is the deadline.
- The last resident judgment was written at 2026-12-17T20:02:38Z. Every resident run for this repository from 2026-12-18T20 to 2026-12-19T08 logged `"turnJudgment":{"status":"unavailable","judgedTurns":0}`.
- The oldest target is the entry that ended at 2026-12-17T01:09:52Z. Its `afterHold` is unchecked and names a transcript file that no longer exists, though its directory does. The cycle returns `unavailable` when the transcript reads as null (`packages/repository-knowledge-runtime/src/owner-rule-turn-rejudge-cycle.ts:265-266`). The drain stops on any status other than `judged` or `deferred` (`owner-rule-turn-rejudge-drain.ts:69`). No attempt is recorded, so the same entry comes first again in the next cycle.
- No surface counts an unchecked turn as kept. The day report keeps `unchecked` apart from `checked` (`packages/repository-knowledge-runtime/src/owner-rule-day-report.ts:156-166`). The command prints it apart (`apps/cli/src/knowledge-rule-enforcement-command.ts:240-248`). An unchecked turn does end without a hold, as a kept one does (`apps/cli/src/turn-judgment-stop.ts:7`).
- `rule_5a3a21b0d1523f57de058652` has scope `assign`, `edit`, and `review`. Its enforcement points are `review` and `turn_words`. On 2026-12-18 the turn judge was given it in 648 turns: 36 kept, 0 violated, 423 not judgeable, and 189 unchecked. Nothing checks a profile against the rule's scope (`packages/repository-knowledge/src/knowledge-rule-enforcement.ts:59-101`).

## Agent instructions

| Agent | Turns | Language verdicts | Turns with a confirmed break | Persona verdicts |
| ----- | ----- | ----------------- | ---------------------------- | ---------------- |
| Noel  | 168   | 46                | 6                            | 0                |
| Haru  | 142   | 136               | 2                            | 0                |
| Orin  | 113   | 67                | 2                            | 0                |
| Sena  | 83    | 36                | 0                            | 0                |
| Yuna  | 52    | 35                | 3                            | 0                |
| Juno  | 46    | 17                | 2                            | 0                |
| Bora  | 36    | 14                | 4                            | 0                |
| Eren  | 32    | 14                | 1                            | 0                |
| All   | 672   | 365               | 20                           | 0                |

- The judge's subjects are the repository's owner rules and Lervo's promise records (`apps/cli/src/turn-judgment-rules.ts`): on 2026-12-18, 13,795 `rule_*` subjects and 665 `lervo_promise_records` subjects. An agent's own instructions, such as its `habit` line for the language, the polite style, and the form of address, are never a subject.
- An agent's instructions reach a Claude session in the launch system prompt (`apps/cli/src/hosted-session-prompt.ts:150-160`) and at `SessionStart` unless the prompt already carried them (`apps/cli/src/room-context.ts:176-179`). The context added to each prompt and tool call carries owner-rule titles and repeat lines, never the agent's instructions (`apps/cli/src/terminal-compact-context.ts:315`).
- A language break is counted and never held ([ADR-0770](../../decisions/knowledge/store/turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md)). The repeat line reaches the agent from its second break, at its next prompt (`apps/cli/src/owner-rule-repeat-attention.ts:106-117`). The line check at the next tool call in [ADR-0744](../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) has no code.
- Confirmed language lines in this conversation were progress lines between tool calls, such as "All still hold (only tests and one registry entry were added; existing cases are unchanged). Confirming each."

## Knowledge use

- A query that returns sources records `context.selected` with origin `agent_query` (`apps/cli/src/knowledge-query-turn-selection.ts:98`): 104 runs in 55 turns and 9 sessions on 2026-12-18, and 77 runs in 31 turns on 2026-12-19 to 08:46. A query with no sources records nothing (`:56`), and no event type records a query's outcome. The 30-second preparation budget is at `packages/repository-context/src/retrieval-preparation-budget.ts:18`, and `context_budget_exceeded` is raised at `context-preparation-host.ts:75`, `:92`, and `:111` in the same package. Whether 9 of 12 queries ran out of budget cannot be read back. Three direct runs on 2026-12-19 took 3.3, 4.1, and 5.1 seconds, and none ran out.
- Per-turn evidence (`apps/cli/src/terminal-turn-observation.ts`): `loaded` was `not_run` in 933 of 933 turns (`:161`), `injected` is the constant `unobserved` (`:167`), and `used` is the constant `unknown` (`:168`). `referenced` was recorded 8 times in all, and 0 of 942 turns had a reference count above 0.
- Turn governance ([ADR-0552](../../decisions/execution/grounding/0552-check-changes-against-the-canon-that-names-them.md), `apps/cli/src/turn-governance.ts:87`) counts as governing every canonical document that names an edited path, and as consulted one that was selected or edited. `.lervo/state/turn-governance.json` records 55 turns on 2026-12-18. 4 have `governingCount` 0, and each of the other 51 missed a governing document, at a median of 26 governing and 25 missed. On 2026-12-19 until 08:53Z, 19 of 20 recorded turns missed one, and the other has `governingCount` 0.
- `tool.called` and `file.changed` events: 0. The order of a query and a write in a turn cannot be read from events.

## Convergence

| Obligation                                                   | Baseline | First stage         | Superseded       |
| ------------------------------------------------------------ | -------- | ------------------- | ---------------- |
| `kconv_ede7f808…`                                            | 05:29:14 | assessment 06:13:58 | 06:22:17         |
| `kconv_d803a93b…`                                            | 06:22:17 | assessment 07:51:24 | 08:21:32         |
| 15 other obligations, `kconv_5f1d07d1…` to `kconv_b5c41f38…` |          | none                | each by the next |

- From 2026-12-18T23:41:39Z to 2026-12-19T08:53:14Z, 17 obligations opened and were superseded, 15 of them before any stage event, at a mean life of 32 minutes. The mean gap between outcomes is 86.8 minutes from 2026-11-28 and 58.8 minutes from 2026-12-18.
- From 2026-11-28 to 2026-12-19T08:53:14Z, all 354 `repository.knowledge.convergence.recorded` events are `superseded` with `source_bytes_changed`. No `normalization_*` stage event was ever recorded.
- Stages do finish. Since 2026-11-28, `repository.knowledge.stage.recorded` has `canonical_review` in state `current` 124 times over 27 obligations, the last at 2026-12-18T22:58:56Z (`kconv_d1d58880…`, superseded at 23:07:56Z), and `canonical_integration` in state `current` 36 times over 14 obligations, the last at 2026-12-08T03:07:22Z (`kconv_adc2f8f0…`). State `current` is written after a stage receipt (`packages/repository-knowledge-runtime/src/stage-receipt.ts:83`, `canonical-integration-stage.ts:144`). An integrated batch with sources left goes back to assessment (`canonical-integration-stage.ts:41`). Normalization debt grew from 874 (11-28) to 1177 (12-08), 1242 (12-10), and 1284 (12-19).
- A stage runs only while the worker turn still has its one provider call (`packages/repository-knowledge-runtime/src/loop.ts:127`, `stage-admission-wait.ts:67-77`). While turns run, that call comes from the foreground share, which rotates among `owner_turns`, `convergence`, and `maintenance` ([ADR-0755](../../decisions/knowledge/maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md), `foreground-share-fairness.ts`). The share allows at most one call per 15 minutes ([foreground measurement](background-knowledge-foreground-share.md)). `convergence` was last granted at 07:51:03 and last refused at 08:55:08. `admission.sqlite` keeps only the last grant of each class, so how often convergence held the share is unknown.
- The successor carries canonical review retries and parked sources ([ADR-0847](../../decisions/knowledge/semantics/canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), CLI 0.102.12), but not a finished assessment, review approval, or integrated batch. `kconv_d803a93b…` assessed again what `kconv_ede7f808…` had assessed.
- Since 2026-12-05, `canonical_review` finished 35 times: 6 approved and 29 rejected. The reviewed batches held 5 drafts, over 4 paths, in 3 of the 35 batches: 2 in `kconv_4d322b17…` at offset 24, 1 in `kconv_8c2fc87d…`, and 2 in `kconv_3d79638c…` (each review's `canonicalBatch` input artifact). 15 of the 29 rejected batches carry a `needs_review` disposition, which review rejects whatever the reviewer says (`packages/repository-knowledge-runtime/src/canonical-review.ts:111-115`); 8 of the 19 retry rationales name it. Most others find a `covered` or `no_change` disposition that the quoted canonical bytes support only in part. A rejection costs one more assessment and review, then halving, then parking (`canonical-isolation.ts`).
- `canonical_integration` goes back to assessment while sources remain, and to `normalization_generation` only after the last (`canonical-integration-stage.ts:41`). On 2026-12-18T22:58Z, 1,267 sources awaited assessment and 1,268 documents awaited normalization (`kconv_d1d58880…` result artifact).
- After CLI 0.102.12 was installed at 2026-12-19T07:53:14Z, two stages finished by 10:37Z, both assessments: `kconv_c09c3ac9…` at 09:31:27 and `kconv_878abcfa…` at 10:27:21. `kconv_d803a93b…` waited at `canonical_review` from 07:51:24 until it was superseded at 08:21:32. Resident cycles kept running; the last was at 10:34:09.
- The 38-hour stop is `kconv_23bff…` at `canonical_integration`, `attention_required` with `knowledge_verification_failed`, from 2026-11-29T22:42:24Z to 2026-12-01T12:59:08Z. 2,362 prepared turns ran during it, and none recorded the convergence line as shown. The longest stop is taken over all history (`apps/cli/src/repository-health-projection.ts:228-258`). A stop is recorded as shown only from the current status line (`apps/cli/src/terminal-prompt-hook.ts:331-346`, `repository-health-appearance.ts:58-85`).
- `review_context_load_failed` came from `instruction_catalog_overflow` at 67 rules against a 64-entry limit. The fix (`2a01ea53c`) shipped in 0.99.1 on 12-16. None was recorded after 2026-12-15T18:11Z.
- `knowledge_unit_extraction_failed` has 0 stage events. Lifecycle debt is 3, and `document-lifecycle.json` was last evaluated on 12-03.
- Link web at 08:42:10: 98 amendments not linked back and 140 canonical documents linked from nowhere, over 1,928 documents and 7,237 links, 0 broken. Back links are written only by the freshness cycle (`freshness-reverse-headers.ts:133-150` from `freshness-stage.ts:257`), which runs only while convergence is parked (`freshness-convergence-gate.ts:9-20`). `freshness-cycle.json` was last written on 12-03.
- Memory canon: 31 checks failed, all `rules_over_cap`, and 0 checked. The 66 owner rules come to about 59,895 characters with their front matter, against a 24,000-character cap per check (`packages/repository-knowledge/src/agent-memory-canon-contract.ts:11`). A partial rule set can settle only a contradiction (`agent-memory-canon.ts:104-105`, `:155-161`).

## Unknown

- How many knowledge queries ran out of budget on any day: no event records it.
- How often convergence held the foreground share: only the last grant of each class is kept.
- Why the 38-hour stop was never placed in any of the 2,362 turns.
- Which 3 lifecycle items are in debt.
- When the missing transcript file was deleted.
