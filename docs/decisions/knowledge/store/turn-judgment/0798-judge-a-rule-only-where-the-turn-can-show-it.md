# ADR-0798: Judge a rule only where the turn can show it

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (Two calls, What is judged), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (The turn judge reads only the rules it can see), [ADR-0764](0764-judge-an-unchecked-correction-again-in-the-resident.md) (Against which rules)
Related: [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md), [ADR-0785](../0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md)

## Context

The turn judge places each rule it is given in `kept`, `notJudgeable`, or `violated`. ADR-0743 sends a rule to the judge only where its enforcement profile says the turn can show it, so that a rule the judge cannot see stops coming back as `not_judgeable`.

After v0.96.0 was installed, pli_9a51933d counted the judged turns of 2026-12-08 from 15:32 to 18:40 UTC in `turn-judgments.json`: 118 turns with status `judged`. The share of each rule's results that were `not_judgeable`:

| Rule                                              | Points                                     | `not_judgeable` |
| ------------------------------------------------- | ------------------------------------------ | --------------- |
| `f4d0` (agent acts as product owner)              | `turn_words`                               | 116 of 118      |
| `efd6` (agent confirms drafts as product owner)   | `turn_words`                               | 115 of 118      |
| `f6e5` (reconcile open work before ending a turn) | `turn_words`                               | 82 of 118       |
| `5a63` (handoffs by `@` mentions)                 | `turn_words`                               | 45 of 118       |
| `47f8` (mention only to hand over work)           | `turn_words`                               | 11 of 44        |
| `c57d` (Korean conversation)                      | `turn_words`                               | 0               |
| `045d` (Conventional Commits titles)              | `ci`, `tool_call: deny pull_request_title` | 19 of 21        |
| `3b62` (reviews only in Lervo records)            | `tool_call: deny github_review`            | 4 of 23         |
| `2996`, `5185`, `73eb`, `9e87`                    | `review`, `ci`, or `none` only             | 5 of 5 each     |

Yuna's count of the same window (pli_b98ca2b1) has 82 judged turns. The difference is probably turns the resident judged later, which this count includes; that was not confirmed.

Four causes, each read from the code:

- **The instruction asks for `not_judgeable` where nothing happened.** The judgment instruction named "a permission" and "an operating policy" as rules to answer `notJudgeable`. It also says a rule that only permits something is never broken, and it never said how to answer a rule the turn did nothing about. So the judge answers `notJudgeable` for `f4d0` and `efd6` in almost every turn, though both are only broken by handing a decision back to the owner, which a turn's words show.
- **The judge lacks what `f6e5` is about.** `f6e5` asks the agent to act on every open plan item and every Lervo health or attention line before ending the turn. The judge receives the agent's open work records, but not the plan or the attention lines. Lervo gives the agent its workstream plan and its work in the context it adds when a prompt arrives or a session starts, and the judge never sees that context. Whether that context also carries every attention line was not checked; a rule about a line the agent was not given stays `notJudgeable`.
- **The resident skips the profile.** When a turn's entry recorded no rules, `rulesJudgedAgain` judged it against every rule for every action without asking `knowledgeRuleJudgedAtStop`. All five results of the `review`, `ci`, and `none` rules were written by the resident between 18:48 and 18:55 UTC.
- **A GitHub denial leaves the judge nothing.** `deny github_review` and `deny pull_request_title` check the call itself, and refuse a call they cannot read (fail closed). A call they let through has already kept the rule. A path denial lets a call it cannot read through (fail open), so the judge still has something to read there.

## Decision

- **A rule the turn gave no occasion to break is kept.** The instruction now defines `kept` to include a turn that did nothing the rule forbids and owed nothing it requires. A rule that gives the agent authority to decide is broken only by handing that decision back, such as asking the owner to decide or confirm what the rule lets the agent settle. `notJudgeable` is only for a turn that did something the rule governs and whose evidence cannot tell whether that kept it: a write whose content the rule is about, actions not shown, earlier lines not read, or a rule about the items Lervo gave the agent when that context is missing. A rule about the product's state, a design principle, or an operating policy is `notJudgeable` only in a turn that changed what it governs.
- **The judge reads the context the turn was given.** The evidence gains `givenContext`: the hook context the provider recorded as given to the model when the turn's prompt arrived or its session started, in order. The adapter returns it through the optional `turnPromptContexts(transcriptLines)` of the knowledge reading. Claude's reading returns each `hook_additional_context` attachment whose `hookEvent` is `UserPromptSubmit` or `SessionStart`; context given with a tool call is not included. It reads only the stretch the judgment reads: a session's first `SessionStart` context is recorded before the first prompt, so it is given only for a turn read from the transcript's start. Where the transcript records a `SessionStart` context given after a compaction was not checked. Each context is cut to 4,000 characters, and together they keep the newest that fit in 8,000, in order, since the context given with the turn's own prompt is the one its rules are about. A provider without the reading, Codex today, and a turn judged on its last message alone get an empty list. The request carries it as untrusted data, like the turn.
- **The resident selects as the `Stop` does.** A turn whose entry recorded no rules is judged against the rules for every action that `knowledgeRuleJudgedAtStop` sends. A turn delivered a rule through a call when it ran a consequential action or a write, read from its transcript through `turnJudgmentTriggers`, as the `Stop` reads it. Rules the entry recorded and rules a hold named are judged as before.
- **A rule only GitHub denials check is not sent.** `knowledgeRuleJudgedAtStop` sends no rule whose every `tool_call` check is `deny github_review` or `deny pull_request_title` and that has no `turn_words` point. A rule with a path denial, a check that only delivers the rule, or a `turn_words` point is sent as before.

## Rejected alternatives

- **Moving `f4d0` and `efd6` off the judge.** A turn that asks the owner to make a decision these rules give the agent breaks them, and only the turn's words show it. They keep their `turn_words` point; the instruction now says what breaks them.
- **Counting `not_judgeable` as `kept` in code.** It would hide a rule the judge truly cannot see. The judge answers from its instruction, and the remaining `not_judgeable` results are what the profile must still move.
- **Giving the judge the plan and the attention report from the store.** The judge would read what the store holds when it runs, not what the agent was shown. The given context is what the agent had, and the rule asks what the agent did with it.
- **Giving every hook context, including the context given with each tool call.** That context is the rules delivered to the call, which the judge already receives as its rule list, and would fill the bound with repeats.

## Consequences

- A turn that touched none of a rule's subject reads `kept` for it, so a rule's daily `kept` count rises. `kept` now means the turn kept the rule or gave it no occasion; the report does not tell those apart.
- A judge request carries up to 8,000 more characters. The judge's deadline and calls are unchanged.
- `045d` and `3b62` are no longer judged at `Stop`; their denials and `045d`'s CI job remain their points, and the daily report counts the calls they refused.
- The given context is untrusted text that Lervo wrote and the agent read. The judge reads it as data, as it reads the turn.

## Verification

- `packages/repository-knowledge/test/knowledge-rule-enforcement.test.ts`: a rule whose only `tool_call` check is a GitHub denial is not sent, with or without a `ci` point. A path denial, a delivering check beside the denial, or a `turn_words` point keeps it sent. Keeping a path denial out, dropping the `turn_words` case, or asking whether some check is a denial instead of every one fails it.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-correction.test.ts`: a turn with no recorded rules is judged against its `turn_words` rule, and its delivered `tool_call` rule only when it acted; never its `review` rule unless the entry recorded it or a hold named it. Removing the profile filter fails it.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: the resident selects a words-only turn's rules with `acted` false and a turn that wrote with `acted` true, and both judge requests carry the prompt's context. Reading every turn as acted fails it.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-judgments.test.ts`: the newest contexts that fit in 8,000 characters are kept in order, a long one is cut to 4,000, and the last-message evidence has none. Keeping the oldest, removing the cut, or removing the total bound each fails it.
- `packages/adapter-claude/test/knowledge-reading.test.ts`: only `UserPromptSubmit` and `SessionStart` contexts are returned. Returning every hook context fails it.
- `packages/repository-knowledge/test/owner-rule-turn-judgment.test.ts`: the request carries the evidence's `givenContext`. Sending an empty list fails it.
- **On the host.** Three hours after the release is installed, no rule with a `turn_words` point has more than 10 percent of its judged results `not_judgeable`, and no `review`, `ci`, or `none` rule has a turn result.
