# Owner rule scope: replay of recorded sessions

Status: `measured`
As of: 2026-12-04

This page records what [deriving scope](../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) and the [delivered form](../../specifications/knowledge/knowledge-store/delivery.md#before-an-action) change for agents. The measure is a replay of recorded sessions through the delivery code, before and after.

## The problem in the records

The owner reported that rules reach agents but agents do not keep them. In 17 ADE edits, Eren's session received the ADE craft rule (`rule_63422dba20862ac6ceb883ae`) in full 3 times and as an ID 53 times.

The store's records agree. On 2026-12-04, store version 107, all 22 rules in force had a `normal` weight and no narrower scope. In Eren's 7 sessions, `knowledge.delivery.recorded` loaded the craft rule in full 5 times and left it out for space 102 times. Two causes stacked:

- Every rule was repository-wide, so delivery had no relevance to order by, and rules came in rule-ID order.
- Each delivered rule carried its YAML frontmatter: 5,689 of 16,110 characters, or 35%. Packing also reserved 300 characters for the omitted-rule line. The craft rule's block was 1,389 characters, so it fit in a 1,500-character delivery only once no other rule was waiting.

## Method

`scripts/evaluation/run-knowledge-delivery-replay.mjs` reads each recorded Claude Code tool call from the session transcript. It classifies the call with the Claude adapter's own reading (`claudeKnowledgeToolCalls`) and runs `selectKnowledgeDelivery` with the store's rules and the session's delivered set. A session start, `clear`, or compaction empties that set, as the hook does. The output holds counts and rule IDs only; transcripts stay on the host.

- **Rules.** The 23 rules in force at store version 114, the same in every arm.
- **Sessions.** Eren's 7 ADE sessions: 3,999 tool calls, 106 of them writes under `apps/ade/`. As a control, 4 sessions of Noel and Haru outside the ADE: 269 tool calls.
- **Arms.**
  - Baseline: delivery as `main` had it at `4ed0aea21`.
  - Delivery: the new delivered form only, without frontmatter and with the reserve shrunk to the count line. All rules still have no narrower scope.
  - After: the new form, with the scopes the derivation decided.
- **Scopes.** `--derive --provider claude` ran the resident's own derivation (`deriveKnowledgeRuleScope`) on each rule with direct provider calls, at `4ed0aea21`, and stored nothing.
- **Held.** A write counts as covered when the rule's full text reached the session since its context last reset, or the write's own deny carried it. Context added by a `PreToolUse` hook arrives after its call, so a write is not covered by its own context.

The replay checks out against the records. On session `60e011ac`, with the rule set of that time, it gave the craft rule 1 full delivery and 19 ID lines, the same counts its records show.

## What the derivation decided

13 rules were derived and 10 were unsure.

- **Scoped to the ADE: 5 rules.** The craft rule, the design-system rule, the disclosure-motion rule, the sidebar footer rule, and the "ADE uses the core fully" rule. Each covers `apps/ade/**` and the ADE specifications under `docs/specifications/execution/product-surfaces/ade-*` and `docs/foundation/ade-convention*`. The craft rule names the ADE craft, design-system, motion, and visual-language documents. The design-system rule names those and the design patterns.
- **Repository-wide: 8 rules.** Examples: answering the owner in Korean, English pull request reviews, batching releases, mentioning each other directly, and reconciling open work before ending a turn.
- **Unsure, kept repository-wide: 10 rules.** 9 rules for `low_confidence`: their meaning leaves open which work they govern. The pull request title rule had its documents and a quote disputed by the check (`check_disagreed`, `check_document_not_named`, `check_quote_does_not_ground`).

Tuning took four runs, each with the same rules. The first run asked for high confidence only when the rule's own words named its paths. Owner rules never name files, so 14 rules came back unsure, every ADE rule among them. The confidence wording was changed to judge meaning. The checker then disputed `apps/ade/**` as too wide for rules about ADE surfaces. It had not been told the principle the proposer works by: cover a whole area when the governed part cannot be told apart by path, because a missed file costs more than one extra delivery. The last change lets a check that disputes only documents keep the scope without them. The derivation is a model call, so a later run can differ. An unsure rule keeps repository scope and is derived again after 7 days.

## Results

Eren's 7 ADE sessions, 106 ADE writes:

| Arm      | ID lines, all rules | Craft rule: full / ID | Footer rule: full / ID | Craft rule held at ADE writes |
| -------- | ------------------: | --------------------: | ---------------------: | ----------------------------: |
| Baseline |               2,716 |              14 / 266 |               14 / 252 |                     103 / 106 |
| Delivery |               1,302 |               14 / 84 |                14 / 42 |                     106 / 106 |
| After    |               1,063 |               14 / 60 |                 14 / 0 |                     105 / 106 |

Control, 4 sessions outside the ADE:

| Arm      | ID lines, all rules | Craft rule: full / ID | "Never silently pass a check": full / ID |
| -------- | ------------------: | --------------------: | ---------------------------------------: |
| Baseline |                 572 |                2 / 53 |                                   3 / 30 |
| Delivery |                 279 |                3 / 18 |                                   3 / 15 |
| After    |                 154 |                 1 / 3 |                                    3 / 9 |

- ID-only lines fall by 61% in the ADE sessions and by 73% in the control. In ADE work, the ADE rules come instead of IDs. In other work, they stay out of the way, and the rules that apply there arrive with fewer IDs around them.
- Each rule still comes in full once per context window, 14 times over these sessions, which is the once-per-session contract.
- Coverage of ADE writes was already high in the replay, because a session that runs long enough eventually receives every rule. In the baseline, the rule usually arrived as the tail of a queue sorted by ID, not because the session touched the ADE. In the after arm, one write went uncovered. The five ADE rules come to about 3,600 characters together, and the 1,500-character budget needs at least three deliveries to carry them all, so a write that comes before all of them arrive can go uncovered. A deny holds a write whose scope has a rule the session has not received, but only once per scope per session.

## Limits

- The replay holds the 2026-12-04 rule set fixed. The recorded deliveries ran against the rule set of their day, which had more rules, so their counts are worse than the baseline here.
- "Held" assumes that the model keeps a delivered rule until its context resets. Whether an agent follows the rule is measured by acknowledgements, not here.
- Only Claude Code sessions replay. Codex has no knowledge reading of its transcript.
- The 1,500-character action budget is unchanged. These numbers are the measured hit rate the delivery page asks for before any budget change.

## Reproducing

```bash
pnpm build
node scripts/evaluation/run-knowledge-delivery-replay.mjs --derive --provider claude --output decisions.json
node scripts/evaluation/run-knowledge-delivery-replay.mjs --transcript <session.jsonl>... \
  --focus rule_63422dba20862ac6ceb883ae --path-prefix apps/ade/ [--scopes decisions.json] [--dist-root <checkout at the base>]
```
