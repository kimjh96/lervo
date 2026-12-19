# ADR-0852: Name why owner discipline goes unchecked, and rebuild each check where it is owned

Status: `proposed`
Decision date: 2026-12-19
Amends: [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) (which lines the next tool call checks), [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) (how a profile is accepted), [ADR-0552](../../execution/grounding/0552-check-changes-against-the-canon-that-names-them.md) (what governs a change), [ADR-0541](../../execution/grounding/0541-bind-agent-queries-to-the-turn-and-observe-path-references.md) (what a query records), [ADR-0847](../semantics/canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md) (what a successor obligation carries), [ADR-0548](../../execution/applications/0548-report-convergence-where-it-runs-and-record-when-stops-are-shown.md) (how the longest stop and its reporting are read)
Amended by: [ADR-0858](../semantics/canonical-review/0858-integrate-an-approved-batch-and-judge-its-undecided-sources-alone.md) (canonical upkeep is measured by the canonical pass first)
Related: [ADR-0738](turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0770](turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), [ADR-0796](turn-judgment/0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md), [ADR-0755](../maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md), [baseline evidence](../../../evidence/quality/owner-discipline-baseline-2026-12-18.md), pli_556fdc15ffb9808ba66f8822

## Context

The owner reported that Lervo does not keep its agents to the owner's rules, the agents' own instructions, or the repository's canon, and that its knowledge upkeep has stopped. Four records cover it: owner rule checks (`pli_3b9808cc`), knowledge use (`pli_da5eda50`), agent instructions (`pli_8ee6ff29`), and canonical upkeep (`pli_4d0509c1`, with `pli_2e426d63`). The [baseline evidence](../../../evidence/quality/owner-discipline-baseline-2026-12-18.md) has every figure and code line below. It was read on this Mac on 2026-12-19, with CLI 0.102.12 installed.

Each area has one cause. None of them is a missing rule, and none is fixed by a list of cases.

### Owner rule checks

**Cause.** The resident that judges turns the `Stop` could not finish has judged nothing since 2026-12-17T20:02Z. Its oldest target names a transcript that no longer exists: the cycle returns `unavailable`, the drain ends on that status, no attempt is recorded, and the same target comes first again.

On 2026-12-18, 303 of 672 turns ended with no verdict, which [ADR-0796](turn-judgment/0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md) leaves to the resident. No count treats an unchecked turn as kept; each keeps `unchecked` apart.

**Second cause.** `rule_5a3a21b0` covers `assign`, `edit`, and `review`, but its profile names only `review` and `turn_words`. Nothing checks that every action in a rule's scope has a point.

### Agent instructions

**Cause.** An agent's own instructions are never judged, and they never stand next to the line the agent writes.

The turn judge's subjects are the owner rules and Lervo's promise records: 0 of 672 turns on 2026-12-18 had a verdict on an agent instruction. Instructions reach a session only at launch and `SessionStart`. A language break is counted, never held (ADR-0770), and the line check at the next tool call (ADR-0744) has no code. Every confirmed break in this conversation was a progress line between tool calls.

### Knowledge use

**Cause.** Lervo records a query only when it returns sources, and never records what a turn read, so it cannot tell a turn that read its canon from one that did not, and the one check it has names every document that mentions a path.

Queries that return sources are `context.selected` with origin `agent_query` ([ADR-0541](../../execution/grounding/0541-bind-agent-queries-to-the-turn-and-observe-path-references.md)); queries that return nothing or run out of budget leave no record. `loaded` was `not_run` in 933 of 933 turns, and `referenced` was 0 in 942 of 942. Turn governance (ADR-0552) counts every canonical document that names an edited path, so it fired on 51 of the 55 recorded turns on 2026-12-18; the other 4 had no governing document.

**Find.** A query returned the edited canonical document in 6 of 9 turns, and 26 of the 63 governing documents a blind reviewer named for 24 turns, all among the 60 on `main` at query time ([Find evidence](../../../evidence/quality/knowledge-query-find-2026-12-18.md)). The phrase branch, weighted 3, adds raw term counts, so 4 documents over 100 KB sit in 91 to 103 of 128 results; without it, 49 of the 60 rank in the top 20, against 34. Preference counts the named paths a document governs, up to `apps/` and `packages/`, so their conventions take the first five places. A named document never prefers itself, and none of the 37 misses names a path its turn edited.

### Canonical upkeep

**Cause.** While agents work, a new commit opens a successor obligation about every half hour, and the successor starts again at assessment. It drops every stage its predecessor finished, so no obligation reaches normalization, which has never run.

All 354 outcomes to 2026-12-19T08:53Z are `superseded` with `source_bytes_changed`, and normalization debt grew from 874 to 1284. Overnight, 15 of 17 obligations were superseded before any stage. ADR-0847 carries review retries and parked sources, but no finished assessment or approval. Four findings follow:

- **Back links.** The freshness cycle, the only writer of back links, runs only while convergence is parked, so the 98 back links and 140 unlinked documents wait on it.
- **The 38-hour stop.** It ended on 2026-12-01. It reads as never shown because the longest stop is taken over all history, and a stop counts as shown only through the current status line.
- **Memory checks.** They settle nothing: the 66 owner rules, about 59,895 characters, exceed the 24,000-character cap of one check, and a partial set can settle only a contradiction.
- **Throughput.** Since 12-05, 29 of 35 reviews rejected their batch. Normalization waits for the canonical pass over all 1,267 sources, so its debt cannot fall before then.

## Decision

Each fix lives in the module that owns the broken decision. None adds an exception list, a per-case pattern, or a weaker check.

### 1. A target the resident cannot read is settled, not retried first

`owner-rule-turn-rejudge-cycle` treats a transcript it cannot read as that target's outcome. It stays `unchecked`, `transcript_unreadable` if no file is there and `transcript_read_failed` if the read failed, spends one attempt, and is left to a later cycle. Only unreadable rules or open work end the drain. Past its attempts, a target is not tried again.

The `rule_compliance_unchecked` attention item gains the age of the oldest turn the resident has not judged. A resident that stops judging then shows up within a day, not two.

### 2. A profile covers its rule's scope

`knowledge-rule-enforcement` accepts a profile only when each scope action has a point that acts on it, or a named `no_mechanism` with its reason. The map from scope action to the points that can act on it lives there once, from ADR-0743's table. A refused profile is proposed again with the uncovered action named. `rule_5a3a21b0` then gets a point for `edit`, which is `review`, or a recorded `no_mechanism`.

### 3. Agent instructions are judged with the owner rules

The turn judge reads the agent's own instructions in force as subjects beside the owner rules, on one path: the same call, verdict record, send-back, and counts. A subject carries only its source, an owner rule or this agent's instruction, so the day report can count per agent. No kind of instruction has a path, context line, trigger, or hold of its own. Instructions with no words to judge, such as a role's scope of work, are `not_judgeable`, as rules are now.

### 4. The line check of ADR-0744 runs on every agent

The check at the next tool call runs for every agent, not only one at step 2. A `PreToolUse` that finds new agent words since the last check hands them to the resident context server and does not wait. At most one check per session is in flight. Words that arrive meanwhile join the next one. Its subjects are the same as the turn judge's. A later `PreToolUse` that reads a confirmed line denies that call once, with the quote, as ADR-0744 decided. Shown words are never held at `Stop` (ADR-0770), whatever they break. A denied call is not a hold. It sends the break back inside the turn that wrote it.

This replaces ADR-0744's triggers of step 2 and ten minutes. The cost is one small-model call per batch of lines. It is measured as tokens per turn and gated like any other performance regression.

### 5. Queries are recorded, reads are observed, and governance names only selected canon

- Every `lervo knowledge query` run records `knowledge.query.answered`: the session and turn when known, a digest of the purpose (never its text), the outcome (`answered`, `no_sources`, `context_budget_exceeded`, or a failure code), the number of sources, and the duration. The `agent_query` selections of ADR-0541 stay as they are and remain `selected`.
- The provider adapter reports the files a turn read through the provider's own read tool, in order with its edits, from the transcript it already reads at `Stop`. A selected source read that way is `loaded`, with origin `agent_read`. A read through a shell command is not parsed. A turn whose reads cannot be observed shows `loaded: unknown`, never `not_run` or 0. `referenced` keeps ADR-0541's meaning.
- Turn governance counts as governing only the canonical sources that the turn's own queries or prepared context selected and that name a path the turn edited. A governing source not loaded before the turn's first edit of that path is `missed`. A turn that edited canonical paths with no query is `no_query`, and is counted apart.

### 6. A successor keeps every finished stage whose inputs did not change

Discovery's `carriedStageData` (ADR-0847) also carries each stage the predecessor finished, with the inputs that stage read:

- **Assessment.** The finished assessment and its workset, with each source's path and content hash, and the context, layout, and delegation it was assessed under. The successor's assessment settles with it and makes no call only when its workset is exactly that input.
- **Review approval.** The batch's `canonicalApproval`, bound to its assessment, source, and draft hashes, policy, and delegation. The successor's review settles with it and makes no call, so an approved batch is not reviewed again.
- **Integrated batches.** Nothing new: the disposition ledger settles their sources while their bytes are unchanged.

A carried stage is kept only while every input it names is unchanged. Otherwise it and every later stage run again.

### 7. Upkeep that waits on convergence is visible and bounded

- **Back-link repair runs while convergence waits.** Writing back links becomes a step of its own. It runs when the relation web equals `HEAD` and convergence is not running a stage, not only while convergence is parked. Back links are bytes the documents already imply, so the step makes no judgment. `docs:check` refuses a change that adds an `Amends:` header without the back link, or a canonical document linked from nowhere. The counts can then only fall.
- **The longest stop is counted over seven days.** It is recorded as shown when any prepared turn during the stop carried a convergence line about it, read from the event stream. A stop that ended unshown becomes one attention item that names its window, and is then marked reported.
- **The memory canon check is split.** It sends the rules in parts within the cap. A lesson is consistent only when every part says so, and contradicted when any part does. A check deferred on a later part keeps how many parts answered and the split they answered, so the next cycle asks only the rest; a different split starts over. A part's answer may name only that part's rules.

### 8. A query prefers the canon nearest its target

- A canonical document a query names governs itself.
- For each named path, preference takes only the nearest level that a document names.
- The phrase branch uses the other branches' inverse document frequency and length normalization. The Find evidence's labelled turns become a test fixture; a ranking change that lowers their governing share fails.

## Implementation order

Smallest first where it restores a check that already exists:

1. Section 1, which restarts the resident judging, and section 6.
2. Sections 5 and 7.
3. Sections 3 and 4.
4. Section 2.

Each step ships with its tests and its release intent, and is measured as below.

## Rejected alternatives

- **Lengthen the `Stop` budget so the judge finishes.** The hook's cost is gated at 200 ms added to each tool call. The resident exists for turns the `Stop` cannot finish, and it is what broke.
- **Hold a turn for a break in shown words.** ADR-0770 removed that because a hold cannot take back a shown line. A denied call sends the break back within the turn, and nothing is written twice.
- **Give convergence a larger foreground share.** The owner's Mac comes first. A successor that keeps its progress makes the existing share enough.
- **Skip a missing transcript by its path or session.** That is a per-case list. An unreadable target becomes an outcome by its reason, whatever the file.
- **Parse shell commands for reads.** That is a cage that grows with every command. Unobserved reads are `unknown`.
- **Count a quoted path as a read.** A quote shows the path was named, not that the text was read. The two stay `referenced` and `loaded`.

## Consequences

- Turns that the `Stop` leaves unchecked are judged by the resident again. Until it catches up, the unchecked count stays high, and the attention item says how old the oldest one is.
- Every agent's lines are checked inside their turn, at one small-model call per batch.
- Agents' instructions get the same counts as owner rules.
- `knowledge.query.answered` is a new event, and the governing count falls from every mention to selected canon.
- `docs:check` refuses new unlinked documents and missing back links.
- The rule lifecycle, knowledge delivery, the attention report contract, turn governance, and the convergence specification change with each step.

## Verification

Measured on this Mac over the first full UTC day after a release that carries steps 1 to 3 is installed. Denominators are all turns of the eight room agents, and all obligations and stages of `prj_ab094111596346d7`. Counts come with their limits, and anything not measured is `unknown`.

- **Rules.** Every turn of the day has a verdict, or is `unchecked` with a reason, by the end of the next day. The resident's oldest unjudged turn is under 24 hours old, and the resident judged turns that day.
- **Agent instructions.** Breaks per agent per day, and the share of them denied at a tool call inside the turn that wrote them.
- **Knowledge use.** Every query run of the day has an outcome. Each turn shows `selected`, `loaded` (or `unknown`), `referenced`, and `missed` or `no_query`. The day's turns with an edit and a missed governing source are counted.
- **Find.** On the fixture and the day's turns, the share whose governing canon was returned, with denominators.
- **Canonical upkeep.** At least one obligation passes `canonical_review`, normalization stage events appear, and normalization debt is lower at the end of the day than at its start. Missing back links and unlinked documents are at most 98 and 140 and do not rise. Memory canon checks settle at least one lesson as consistent.
- **Tests.**
  - A resident drain with an unreadable first target judges the second.
  - A profile without a point for a scope action is refused.
  - A judge call carries the agent's instructions.
  - A confirmed line denies the next call once.
  - A successor with unchanged bytes starts after assessment, and one whose approved batch is unchanged settles its review without a call.
  - A changed source, policy, or delegation drops the carried stage and every stage after it.
  - `docs:check` refuses an `Amends:` header without its back link.
