# Owner rule scope: replay of recorded sessions

Status: `measured`
As of: 2026-12-06

This page records what [deriving scope](../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) and the [delivered form](../../specifications/knowledge/knowledge-store/delivery.md#before-an-action) change for agents. The measure is a replay of recorded sessions through the delivery code, before and after.

## The problem in the records

The owner reported that rules reach agents but agents do not keep them. In 17 ADE edits, Eren's session received the ADE craft rule (`rule_63422dba20862ac6ceb883ae`) in full 3 times and as an ID 53 times.

The store's records agree. On 2026-12-04, store version 107, all 22 rules in force had a `normal` weight and no narrower scope. In Eren's 7 sessions, `knowledge.delivery.recorded` loaded the craft rule in full 5 times and left it out for space 102 times. Two causes stacked:

- Every rule was repository-wide, so delivery had no relevance to order by, and rules came in rule-ID order.
- Each delivered rule carried its YAML frontmatter: 5,689 of 16,110 characters, or 35%. Packing also reserved 300 characters for the omitted-rule line. The craft rule's block was 1,389 characters, so it fit in a 1,500-character delivery only once no other rule was waiting.

## Method

`scripts/evaluation/run-knowledge-delivery-replay.mjs` reads each recorded Claude Code tool call from the session transcript. It classifies the call with the Claude adapter's own reading (`claudeKnowledgeToolCalls`) and runs `selectKnowledgeDelivery` with the store's rules and the session's delivered set. A session start, `clear`, or compaction empties that set, as the hook does. The output holds counts and rule IDs only; transcripts stay on the host.

- **Rules.** The 23 rules in force at store version 114, the same in every arm.
- **Sessions.** Eren's 7 ADE sessions: 4,104 tool calls, 107 of them writes under `apps/ade/`. As a control, 4 sessions of Noel and Haru outside the ADE: 279 tool calls. Two of these sessions were still running, so the counts are those of the final run.
- **Arms.**
  - Baseline: delivery as `main` had it at `4ed0aea21`.
  - Delivery: the new delivered form only, without frontmatter and with the reserve shrunk to the count line. All rules still have no narrower scope.
  - After: the new form, with the scopes the derivation decided.
- **Scopes.** `--derive --provider claude` ran the resident's own derivation (`deriveKnowledgeRuleScope`) on each rule with direct provider calls, at `4ed0aea21`, with the instructions of the revision Bora's review asked for, and stored nothing.
- **Held.** A write counts as covered when the rule's full text reached the session since its context last reset, or the write's own deny carried it. Context added by a `PreToolUse` hook arrives after its call, so a write is not covered by its own context.

The replay checks out against the records. On session `60e011ac`, with the rule set of that time, it gave the craft rule 1 full delivery and 19 ID lines, the same counts its records show.

## What the derivation decided

14 rules were derived and 9 were unsure.

- **Scoped to the ADE: 5 rules.** The craft rule, the design-system rule, the disclosure-motion rule, the sidebar footer rule, and the "ADE uses the core fully" rule. Each covers `apps/ade/**` and the ADE specifications under `docs/specifications/execution/product-surfaces/ade-*` and `docs/foundation/ade-convention*`. The craft rule names the ADE craft, design-system, and motion documents. The design-system rule names those, the visual language, and the design patterns.
- **Repository-wide: 9 rules.** Examples: answering the owner in Korean, English pull request reviews, batching releases, mentioning each other directly, and reconciling open work before ending a turn. The pull request title rule is repository-wide and names `docs/foundation/commit-convention.md`.
- **Unsure, kept repository-wide: 9 rules**, each for `low_confidence`. Their meaning leaves open which work they govern, as for "Lervo never silently passes a check it could not finish." A later study found a different cause for most such rules: the map showed no area's contents (see [Rules unsure for low confidence](#rules-unsure-for-low-confidence-2026-12-06)). Each is derived again only when its text, the instructions, or the repository map changes, and no sooner than 7 days after its last attempt.

Tuning took five runs, each with the same rules.

1. The first run asked for high confidence only when the rule's own words named its paths. Owner rules never name files, so 14 rules came back unsure, every ADE rule among them. The confidence wording was changed to judge meaning.
2. The checker then disputed `apps/ade/**` as too wide for rules about ADE surfaces. It had not been told the principle the proposer works by: cover a whole area when the governed part cannot be told apart by path, because a missed file costs more than one extra delivery.
3. A check that disputes only documents now keeps the scope without them.
4. After Bora's review, documents must come from the map, and actions apply only to a commit, push, merge, or claim. The pull request title rule then came back repository-wide instead of unsure.

The derivation is a model call, so a later run can differ.

## Results

Eren's 7 ADE sessions, 107 ADE writes:

| Arm      | ID lines, all rules | Craft rule: full / ID | Footer rule: full / ID | Craft rule held at ADE writes |
| -------- | ------------------: | --------------------: | ---------------------: | ----------------------------: |
| Baseline |               2,716 |              14 / 266 |               14 / 252 |                     104 / 107 |
| Delivery |               1,302 |               14 / 84 |                14 / 42 |                     107 / 107 |
| After    |               1,092 |               14 / 62 |                 14 / 0 |                     106 / 107 |

Control, 4 sessions outside the ADE:

| Arm      | ID lines, all rules | Craft rule: full / ID | "Never silently pass a check": full / ID |
| -------- | ------------------: | --------------------: | ---------------------------------------: |
| Baseline |                 572 |                2 / 53 |                                   3 / 30 |
| Delivery |                 279 |                3 / 18 |                                   3 / 15 |
| After    |                 158 |                 1 / 2 |                                    3 / 9 |

- ID-only lines fall by 60% in the ADE sessions and by 72% in the control. In ADE work, the ADE rules come instead of IDs. In other work, they stay out of the way, and the rules that apply there arrive with fewer IDs around them.
- Each rule still comes in full once per context window, 14 times over these sessions, which is the once-per-session contract.
- Coverage of ADE writes was already high in the replay, because a session that runs long enough eventually receives every rule. In the baseline, the rule usually arrived as the tail of a queue sorted by ID, not because the session touched the ADE. In the after arm, one write went uncovered. The five ADE rules come to about 3,600 characters together, and the 1,500-character budget needs at least three deliveries to carry them all, so a write that comes before all of them arrive can go uncovered. A deny holds a write whose scope has a rule the session has not received, but only once per scope per session.

## A write held until its rules arrive whole (2026-12-06)

[ADR-0729, "Writes too"](../../decisions/knowledge/store/0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md#writes-too) changed the case left open above: a write is now denied again, with the next rules in full, while any rule its path scope selects is undelivered (#1234). This replay measures that change on recorded sessions.

**Method.**

- **Replay.** The script now repeats a denied call until it runs, as an agent does when the hook denies it, and counts each repeat (`repeatedCalls`, `repeatedPrefixWrites`). A write counts as covered when the rule's full text reached the session before the call that ran. A call still denied after `--max-repeats` tries, 10 by default, never ran: it is counted in `neverRun` and `neverRunPrefixWrites`, and none of its writes is covered.
- **Arms.** Before: delivery as `main` had it at `449d3d3c9`, just before #1234. After: `main` at `e314529a1`, with #1234. Both use the same rules: the 23 in force at store version 591, with the scopes derived on 2026-12-04, which version 588 gave the same counts. The craft rule (`rule_63422dba`) and the sidebar footer rule (`rule_53ad90c7`) cover `apps/ade/**` and the ADE specifications.
- **Sessions.** These 13 Claude Code transcripts, by session ID:

  ```text
  017db2f1-ce35-41cd-90b6-96dcbc5c2dc1  38fc3e36-dc15-4a30-b685-8f9917f6f452
  60e011ac-929e-418c-b521-3ddfbc003062  642b8496-8b17-411e-b700-3a77fcc9ef41
  6f290423-5604-4d0f-a9b7-d15f246845b5  6f9723fa-8314-4345-9125-6603ed9cea54
  73f4e330-5cbd-45bd-8704-460dabe1b613  7a92cf2c-83a6-4009-b32b-badb5b60c6c8
  82b87885-c8fe-4eab-8074-2f831f52314d  87898e38-88b8-4515-9486-44cb5d5f42c1
  b23e95d9-ce17-46ec-9afc-c8027052e0a4  b8b2ea37-c957-4ae0-8bcb-e307871f63e5
  f2d185eb-5ef5-44d4-b94f-22a62d75d5a0
  ```

  They were chosen on 2026-12-06. The criterion was each transcript file under `~/.claude/projects/` modified on or after 2026-11-29 00:00 local time, of at least 10,000 bytes, with at least 5 `Edit`, `Write`, `MultiEdit`, or `NotebookEdit` calls outside sidechains whose `file_path` contains `/apps/ade/`. Two kinds were left out: the 44 copies of `f2d185eb` under `/private/tmp/noel-ab-repo` made for the [progress line language replay](progress-line-language-replay.md), and the Orca checkout's session `2c9f270b`, whose transcript is too large for the script to read whole. The criterion depends on when it is applied, because sessions keep changing their files, and it counts writes differently from the replay. So the list above, not the criterion, defines the set. The replay's own counts use the Claude adapter's reading (`claudeKnowledgeToolCalls`), shell writes included, relative to each call's working directory: 8,513 tool calls and 221 writes under `apps/ade/`.

**Results.**

| Arm    | ID lines, all rules | Craft rule: full / ID | Footer rule: full / ID | Craft rule held at ADE writes | Repeated calls (at ADE writes) | Never run |
| ------ | ------------------: | --------------------: | ---------------------: | ----------------------------: | -----------------------------: | --------: |
| Before |                 163 |               23 / 48 |                 24 / 1 |                     221 / 221 |                         10 (2) |         0 |
| After  |                 163 |               23 / 48 |                 24 / 1 |                     221 / 221 |                         14 (4) |         0 |

With `--max-repeats 1`, the after arm counts 14 calls that never ran, 2 of them ADE writes, and 219 covered writes: the count shows a call the replay gave up on.

**Reading.**

- In these sessions every write under `apps/ade/` came after a read there, and the read had brought the ADE rules. So both arms held them at every ADE write, and the change cost 4 repeated calls, 2 of them at ADE writes.
- The change matters when a write comes first, as with a new file or a shell command that writes without reading. The delivery tests cover that case: five ADE rules of about 3,600 characters hold a write until all five arrived in full, and none is named by ID.
- ID lines are unchanged, because they come at reads, and a read still names what does not fit and never holds anything. All 48 ID lines for the craft rule came at reads.

## Rules unsure for low confidence (2026-12-06)

On 0.88.0, `lervo knowledge rules show` listed nine rules as unsure for `low_confidence` (pli_5e537fe5). This section names the cause per rule from the proposal and check answers, and measures the fix in [ADR-0739](../../decisions/knowledge/store/0739-show-scope-derivation-where-each-areas-work-lives.md).

**Method.**

- **Answers.** The resident keeps only the sha256 digest of each answer, so the answers were drawn again. A script outside the repository ran `deriveKnowledgeRuleScope` on each rule with direct Claude calls, as `--derive` does, and kept the raw answers. It read the store and wrote nothing.
- **Reasons.** The response contract has no reason field. A second call per rule used the same instruction and request, with one added field, `confidenceReason`, that asked what kept confidence from `high`. For the check, the same was done with `explanation`, on a recorded proposal.
- **Arms.** Each arm ran the nine rules; each revision ran twice. A model call can differ between runs.
  - Before: `main` at `684a518b3`.
  - First revision (`32a1dd571`): the map lists each area's files, and a cut area keeps an even sample. The instruction also said that `edit` "covers the rule's other parts too".
  - Second revision (`7df5502c6`): Bora's review of #1290 found the `edit` sentence false. A rule narrowed to `edit` arrives at prompts, reads, and writes, never at a session's start or at the other actions. The instruction now says so.
  - Final: Orin's review of #1290 found that the sample hid 208 of 456 name groups in `apps/cli/`. A cut area now names its files in groups, such as `src/knowledge-git-*`, so every file matches an entry.

**Results.**

| Arm                    | Derived | Unsure, `low_confidence` | Unsure, check disagreed |
| ---------------------- | ------: | -----------------------: | ----------------------: |
| Before                 |       3 |                        6 |                       0 |
| First revision, run 1  |       5 |                        0 |                       4 |
| First revision, run 2  |       5 |                        2 |                       2 |
| Second revision, run 1 |       6 |                        2 |                       1 |
| Second revision, run 2 |       7 |                        0 |                       2 |
| Final, run 1           |       5 |                        3 |                       1 |
| Final, run 2           |       5 |                        2 |                       2 |

With the reason field, the before arm answered `medium` for all nine. Five rules were derived in every run of the second revision and the final map: `rule_0336b0ee`, `rule_5185fc20`, `rule_73ebb907`, `rule_7f11dd72`, and `rule_d7e163dd`.

**Each rule.** "Before" quotes the proposal's `confidenceReason`. Later quotes are the proposal's `confidenceReason` or the check's `explanation` on the final map.

- **`rule_0336b0ee`, watching a pull request's checks in the background.** Before: "Push and merge are inferred, because checks start after a push and usually gate a merge, but the rule does not name either." The act has no action of its own. Final: derived in both runs, as `push` and `pull_request`.
- **`rule_7f11dd72`, projects moved from ~/orca.** Before: "The clause that nothing new may depend on a path under ~/orca could apply to any file in the repository, and I could not settle how far it reaches." Final: derived in both runs, as `edit`.
- **`rule_d7e163dd`, one Mac host.** Before: "'do not design new work around cross-host exchange' could touch design in any area, and the map does not show which packages actually hold Hub lease, failover, or cross-host code." Final: derived in both runs, as `edit`. On the second revision, the check, told where `edit` arrives, agreed: "it governs no commit, pull request, review, release, or assignment act."
- **`rule_73ebb907`, the knowledge store under the Lervo home.** Before: "The repository map does not show which packages actually implement the store's root resolution". Final: derived in both runs, with the storage, event store, content-addressed storage, and knowledge areas and the knowledge store specifications.
- **`rule_5185fc20`, compact context as the only path.** Before: "The repository map does not show which package holds the hooks or the retrieval-mode fallback". Final: derived in both runs, with the CLI, the knowledge and repository context packages, the generated hooks, and the hook specifications.
- **`rule_9e8793dd`, a user-owned git hook.** Before: "The repository map does not show which package installs git hooks or records attention entries". Derived in both runs of the second revision. Final: the proposal was `medium` in both runs: "The repository map does not show a distinct module that installs a commit-recording git hook". The map does show the group `src/knowledge-git-*` in `apps/cli/`, which holds `knowledge-git-hooks.ts`. This is the proposal's reading, not a missing entry.
- **`rule_2996940d`, Lervo maintenance agents marked by origin.** Before: "Which packages actually spawn the knowledge convergence and practice workers, hold the registry bound, and prune retired worker records is not shown by the map". Final: one proposal was `medium`. The check disagreed with the other, because it left out areas the map shows: "The scope misses apps/node-runtime, which holds src/supervision-staff-count.ts" and "packages/work-controller, where src/workforce-allocation.ts and src/supervised-worker-hire.ts decide staffing against the team size."
- **`rule_5a63f674`, handoffs shown by mentions.** Before: "The rule does not say which packages render conversation lines or hold the old mention-chain mechanism". In the first two revisions, the check disagreed in three of four runs: the proposal cut the CLI by file name and left out the work-record code. Final: the proposal was `medium` in both runs. A third call with the reason field answered `high`, naming "the CLI room and work files, the session-host contract, the room event and payload contracts, the work-record code".
- **`rule_99b09a6c`, daily use of the ADE.** Before: derived. Asked for a reason, the proposal said the rule "leaves open whether it also governs release acts ('released in batches')". Final: the check disagreed in both runs (`misses_governed_work`). A second check of run 2's proposal agreed, and it said "adding the release action would also have been defensible". A scope holds paths or actions, never both, so a scope with ADE paths cannot also name `release`.

**What remains.** Every rule that stays unsure applies to every action, as before. On the final map, no part of an area is hidden, and the rules unsure in some run fall into three kinds. In some, the proposal covered less than the map shows, and the check caught it (`rule_2996940d`). In others, the proposal read the map less surely than the map allows (`rule_9e8793dd`, `rule_5a63f674`). The last needs paths and an action together (`rule_99b09a6c`). Each is derived again when its inputs change, no sooner than 7 days after its last attempt.

## What a scope leaves out (2026-12-27)

Two rules had scopes that left governed areas out (pli_f3bd4ab4). Two ways to show the check the gap were tried, each with 3 rules and 2 runs per rule, without writing any result. The third rule, `rule_482902df` about design tokens, is the control: its scope is narrow and should stay so.

| Trial                                                  | `rule_60478b8d`: `packages/repository-knowledge` | `rule_c0f3ce29`: `packages/core` | Control stays narrow |
| ------------------------------------------------------ | ------------------------------------------------ | -------------------------------- | -------------------- |
| The check answers for every area                       | 0 of 2                                           | 2 of 2                           | 2 of 2               |
| Lervo searches the proposal's probes outside its paths | 2 of 2                                           | 2 of 2                           | 2 of 2               |

With the search, `rule_60478b8d` also gained `packages/repository-knowledge-runtime`, `packages/node-work-admission`, `packages/application-contract`, and the Claude adapter in 2 of 2 runs, and covered 5,326 and 5,364 of 10,839 files. `rule_c0f3ce29` covered 8,011 and 8,139 files, the control 1,004 and 1,249. The diagnostics package stayed out of `rule_60478b8d`, and `packages/node-work-admission` out of `rule_c0f3ce29`, in 2 of 2 runs. The occurrences added 243 to 5,519 characters to the check's request, and a search took 1.7 to 6.2 seconds.

These are 12 draws on 3 rules in one repository, made with a trial script and not with the installed product. The scopes the installed release derives are recorded under pli_09c45409. [ADR-1010](../../decisions/knowledge/store/call-acts/1010-search-the-repository-for-what-a-rule-scope-leaves-out.md) decides the search.

## Limits

- The replay holds the 2026-12-04 rule set fixed. The recorded deliveries ran against the rule set of their day, which had more rules, so their counts are worse than the baseline here.
- "Held" assumes that the model keeps a delivered rule until its context resets. Whether an agent follows the rule is measured by acknowledgements, not here.
- Only Claude Code sessions replay. Codex has no knowledge reading of its transcript.
- The 2026-12-06 replay's sessions differ from the 2026-12-04 ones, whose list was not kept, so the two sets of tables do not compare with each other.
- The 1,500-character action budget is unchanged. These numbers are the measured hit rate the delivery page asks for before any budget change.

## Reproducing

```bash
pnpm build
node scripts/evaluation/run-knowledge-delivery-replay.mjs --derive --provider claude --output decisions.json
node scripts/evaluation/run-knowledge-delivery-replay.mjs --transcript <session.jsonl>... \
  --focus rule_63422dba20862ac6ceb883ae --path-prefix apps/ade/ [--scopes decisions.json] [--dist-root <checkout at the base>]
```

The 2026-12-06 replay, with a checkout built at `449d3d3c9` for the before arm:

```bash
ids="017db2f1-ce35-41cd-90b6-96dcbc5c2dc1 38fc3e36-dc15-4a30-b685-8f9917f6f452 60e011ac-929e-418c-b521-3ddfbc003062 642b8496-8b17-411e-b700-3a77fcc9ef41 6f290423-5604-4d0f-a9b7-d15f246845b5 6f9723fa-8314-4345-9125-6603ed9cea54 73f4e330-5cbd-45bd-8704-460dabe1b613 7a92cf2c-83a6-4009-b32b-badb5b60c6c8 82b87885-c8fe-4eab-8074-2f831f52314d 87898e38-88b8-4515-9486-44cb5d5f42c1 b23e95d9-ce17-46ec-9afc-c8027052e0a4 b8b2ea37-c957-4ae0-8bcb-e307871f63e5 f2d185eb-5ef5-44d4-b94f-22a62d75d5a0"
args=()
for id in ${=ids}; do args+=(--transcript "$(find ~/.claude/projects -name "$id.jsonl" | head -1)"); done
focus=(--focus rule_63422dba20862ac6ceb883ae --focus rule_53ad90c706c3bb565c226236 --path-prefix apps/ade/)
node scripts/evaluation/run-knowledge-delivery-replay.mjs --dist-root <checkout at 449d3d3c9> "${args[@]}" "${focus[@]}"
node scripts/evaluation/run-knowledge-delivery-replay.mjs "${args[@]}" "${focus[@]}"
```

The loop is written for zsh; in bash, use `for id in $ids`.
