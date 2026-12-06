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
- **Unsure, kept repository-wide: 9 rules**, each for `low_confidence`. Their meaning leaves open which work they govern, as for "Lervo never silently passes a check it could not finish." Each is derived again only when its text, the instructions, or the repository map changes, and no sooner than 7 days after its last attempt.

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

- **Replay.** The script now repeats a denied call until it runs, as an agent does when the hook denies it, and counts each repeat. A write counts as covered when the rule's full text reached the session before the call that ran. A call denied 10 times in a row would count as never run; none was.
- **Arms.** Before: delivery as `main` had it at `449d3d3c9`, just before #1234. After: `main` at `e314529a1`, with #1234. Both use the same rules: the 23 in force at store version 588, with the scopes derived on 2026-12-04. The craft rule (`rule_63422dba`) and the sidebar footer rule (`rule_53ad90c7`) cover `apps/ade/**` and the ADE specifications.
- **Sessions.** Every Claude Code session since 2026-11-29 that wrote under `apps/ade/` at least 5 times: 13 sessions, 8,513 tool calls, 221 writes under `apps/ade/`. Eren's `60e011ac` and `f2d185eb` are among them. Two kinds were left out:
  - the 44 copies of `f2d185eb` made for the [progress line language replay](progress-line-language-replay.md);
  - one session of 14,764 tool calls in the Orca checkout (`2c9f270b`), whose transcript is too large for the script to read whole.

**Results.**

| Arm    | ID lines, all rules | Craft rule: full / ID | Footer rule: full / ID | Craft rule held at ADE writes | Repeated calls (at ADE writes) |
| ------ | ------------------: | --------------------: | ---------------------: | ----------------------------: | -----------------------------: |
| Before |                 163 |               23 / 48 |                 24 / 1 |                     221 / 221 |                         10 (2) |
| After  |                 163 |               23 / 48 |                 24 / 1 |                     221 / 221 |                         14 (4) |

**Reading.**

- In these sessions every write under `apps/ade/` came after a read there, and the read had brought the ADE rules. So both arms held them at every ADE write, and the change cost 4 repeated calls, 2 of them at ADE writes.
- The change matters when a write comes first, as with a new file or a shell command that writes without reading. The delivery tests cover that case: five ADE rules of about 3,600 characters hold a write until all five arrived in full, and none is named by ID.
- ID lines are unchanged, because they come at reads, and a read still names what does not fit and never holds anything. All 48 ID lines for the craft rule came at reads.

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
