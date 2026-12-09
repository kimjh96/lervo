# ADR-0798: Judge every rule a turn applies to, with the context it was given

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (Two calls, What is judged), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (The turn judge reads only the rules it can see), [ADR-0764](0764-judge-an-unchecked-correction-again-in-the-resident.md) (Against which rules)
Related: [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md), [ADR-0785](../0785-count-review-ci-and-work-record-results-in-the-daily-owner-rule-report.md), [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md)

## Context

The turn judge places each rule it is given in `kept`, `notJudgeable`, or `violated`. ADR-0743 sent a rule to the judge only where its enforcement profile said the turn could show it, so that a rule the judge cannot see would stop coming back as `not_judgeable`.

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

Yuna's records of the full day say the filter itself was the larger fault. pli_07b7e918: "12-08 report has 10 of 27 in-force rules never checked". pli_36560f73: "knowledgeRuleJudgedAtStop drops rules whose points are only review or ci, so 10 of 27 were never checked on 12-08." A `review` or `ci` point runs only where a review or a pull request runs, and most turns reach neither, so a rule the profile took from the judge went unchecked in those turns.

Three causes, each read from the code:

- **The instruction asks for `not_judgeable` where nothing happened.** The judgment instruction named "a permission" and "an operating policy" as rules to answer `notJudgeable`. It also says a rule that only permits something is never broken, and it never said how to answer a rule the turn did nothing about. So the judge answers `notJudgeable` for `f4d0` and `efd6` in almost every turn, though both are only broken by handing a decision back to the owner, which a turn's words show. The `review`, `ci`, and `none` rules came back `not_judgeable` for the same reason.
- **The judge lacks what `f6e5` is about.** `f6e5` asks the agent to act on every open plan item and every Lervo health or attention line before ending the turn. The judge receives the agent's open work records, but not the plan or the attention lines. Lervo gives the agent its workstream plan and its work in the context it adds when a prompt arrives or a session starts, and the judge never sees that context. Whether that context also carries every attention line was not checked; a rule about a line the agent was not given stays `notJudgeable`.
- **The profile decides what the judge reads.** `knowledgeRuleJudgedAtStop` sent no rule whose points were only `work_record`, `review`, `ci`, or `none`, and a rule with a `tool_call` point only in a turn that delivered it. The resident did not ask it when a turn's entry recorded no rules, so the two paths disagreed, and all five results of the `review`, `ci`, and `none` rules in the window were written by the resident between 18:48 and 18:55 UTC. Removing `not_judgeable` by removing the rule hid it from the report instead.

## Decision

- **A rule the turn gave no occasion to break is kept.** The instruction now defines `kept` to include a turn that did nothing the rule forbids and owed nothing it requires. A rule that gives the agent authority to decide is broken only by handing that decision back, such as asking the owner to decide or confirm what the rule lets the agent settle. `notJudgeable` is only for a turn that did something the rule governs and whose evidence cannot tell whether that kept it: a write whose content the rule is about, actions not shown, earlier lines not read, or a rule about the items Lervo gave the agent when that context is missing. A rule about the product's state, a design principle, or an operating policy is `notJudgeable` only in a turn that changed what it governs.
- **The judge reads the context the turn was given.** The evidence gains `givenContext`: the hook context the provider recorded as given to the model when the turn's prompt arrived or its session started, in order. The adapter returns it through the optional `turnPromptContexts(transcriptLines)` of the knowledge reading. Claude's reading returns each `hook_additional_context` attachment whose `hookEvent` is `UserPromptSubmit` or `SessionStart`; context given with a tool call is not included. It reads only the stretch the judgment reads: a session's first `SessionStart` context is recorded before the first prompt, so it is given only for a turn read from the transcript's start. Where the transcript records a `SessionStart` context given after a compaction was not checked. Each context is cut to 4,000 characters, and together they keep the newest that fit in 8,000, in order, since the context given with the turn's own prompt is the one its rules are about. A provider without the reading, Codex today, and a turn judged on its last message alone get an empty list. The request carries it as untrusted data, like the turn.
- **A point adds a check and never takes a rule from the judge.** `knowledgeRuleJudgedAtStop` is removed. The `Stop` judges a turn against every rule it applies to, whatever points the rule's profile names: every rule for every action in each turn, and a narrower rule where the turn's calls or checked writes select it by scope ([ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md)). A `review`, `ci`, `work_record`, or `tool_call` point checks the rule again where it runs, and the daily report counts both.
- **The resident judges what the `Stop` judges.** A turn whose entry recorded no rules is judged against every rule for every action, whether or not it acted. Rules the entry recorded and rules a hold named are judged as before.

## Rejected alternatives

- **Moving `f4d0` and `efd6` off the judge.** A turn that asks the owner to make a decision these rules give the agent breaks them, and only the turn's words show it. They keep their `turn_words` point; the instruction now says what breaks them.
- **Counting `not_judgeable` as `kept` in code.** It would hide a rule the judge truly cannot see. The judge answers from its instruction, and the remaining `not_judgeable` results are what the instruction or the evidence must still answer.
- **Keeping the profile filter and fixing only the resident.** The first version of this decision did that: the resident asked the profile as the `Stop` did, and a rule only GitHub denials checked was not sent either. It left 10 of 27 rules unjudged in most turns, and ADR-0808 retired both GitHub denials, so they no longer check anything the judge could skip.
- **Giving the judge the plan and the attention report from the store.** The judge would read what the store holds when it runs, not what the agent was shown. The given context is what the agent had, and the rule asks what the agent did with it.
- **Giving every hook context, including the context given with each tool call.** That context is the rules delivered to the call, which the judge already receives as its rule list, and would fill the bound with repeats.

## Consequences

- A turn that touched none of a rule's subject reads `kept` for it, so a rule's daily `kept` count rises. `kept` now means the turn kept the rule or gave it no occasion; the report does not tell those apart.
- Every rule in force has a turn result each day a turn runs. A rule with only a `review`, `ci`, or `work_record` point, or with `none`, is judged in each turn as well as at its point; the profile no longer changes what the judge reads.
- A judge request carries up to 8,000 more characters of context and more rules. The judge's deadline and calls are unchanged.
- The given context is untrusted text that Lervo wrote and the agent read. The judge reads it as data, as it reads the turn.

## Verification

- `apps/cli/test/turn-judgment-rules.test.ts`: three rules for every action are judged in a turn that made no call and in a turn that ran a command, and a narrower rule only in the turn that selected it. Dropping the rules for every action or the selected writes fails it.
- `apps/cli/test/knowledge-rule-enforcement-command.test.ts`: with the real store, a rule is judged in a command turn and in a quiet turn under each of the profiles `review`, `ci`, `tool_call`, `none`, and `work_record`. A rule scoped to `apps/ade/**` with a `ci` point is judged in the command turn and not in the quiet one. Restoring the `Stop`'s profile filter fails both.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-correction.test.ts`: a turn with no recorded rules is judged against its `turn_words`, `review`, and `tool_call` rules for every action; a turn that recorded rules, against those and the rules a hold named. Restoring a profile filter fails it.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: the resident judges a words-only turn and a turn that wrote, and both judge requests carry the prompt's context.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-judgments.test.ts`: the newest contexts that fit in 8,000 characters are kept in order, a long one is cut to 4,000, and the last-message evidence has none. Keeping the oldest, removing the cut, or removing the total bound each fails it.
- `packages/adapter-claude/test/knowledge-reading.test.ts`: only `UserPromptSubmit` and `SessionStart` contexts are returned. Returning every hook context fails it.
- `packages/repository-knowledge/test/owner-rule-turn-judgment.test.ts`: the request carries the evidence's `givenContext`. Sending an empty list fails it.
- **On the host.** Three hours after the release is installed, no rule has more than 10 percent of its judged results `not_judgeable`. A full day's `lervo knowledge rules report` shows every rule in force judged at `Stop`.
