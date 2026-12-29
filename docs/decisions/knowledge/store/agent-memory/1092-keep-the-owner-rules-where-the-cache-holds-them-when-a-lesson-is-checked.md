# ADR-1092: Keep the owner rules where the cache holds them when a lesson is checked

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (decision 3, a new entry is asked about at once; one with no path and no action now waits until a session gets it, and the rules leave the request)
Related: [ADR-0536](../../../execution/providers/admission/0536-admit-provider-clis-by-contract.md) (the no-tool run, which gains a shared context), [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (one entry in a call, which stays), [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a changed rule and many entries), [ADR-0919](../delivery-evidence/0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (what a session start holds), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_ca6ec6312565c1d187e9a5d0

## Context

The check against canon made 6,029 calls on 2026-12-28. The owner wants a call made only where it is needed, at the least cost, with nothing lost in how well rules and lessons are kept. ADR-1079 is in CLI 0.109.0, installed that day at 18:47Z.

**What the calls after that ask.** Of 755 calls about one entry whose question is recorded, from the installation to about 24:00Z (lervo 460, axli 295):

| The call asked about                                 | lervo | axli |
| ---------------------------------------------------- | ----- | ---- |
| Words already judged against the same rules          | 12    | 0    |
| An entry whose text reached no session since written | 93    | 108  |
| Anything else                                        | 355   | 187  |

The calls did not fall at once because entries written in the last three days were still waiting for their first check. What stays after that follows what agents write: 420 to 590 new or changed texts a day in lervo and 44 to 259 in axli, each with three calls in lervo and four in axli, since a call holds at most 24,000 characters of rules.

**Two causes are left.**

1. **Every call pays for the rules anew.** The rules stand in the request beside the entry. Claude Code marks two places for its cache, the end of the system prompt and the end of the request, and keeps both for an hour at twice the price of plain input. A request that differs in one word is a new one, so each call wrote about 10,300 tokens to the cache and read 808, though the rules in it were the same as in the call before.
2. **An entry nobody will read is asked about while it is new.** An entry with no path and no action comes to an agent only at that agent's session start, where owner rules and other memory come first. Of the axli decisions without a path that were written from 12-22 to 12-26, 6 of 206 were read, and of the feedback 0 of 31. In lervo it was 151 of 238 decisions, 79 of 102 results, and 3 of 59 feedback entries. With a path, 97 to 99% were read.

## Decision

1. **What many calls share goes ahead of what differs.** The no-tool run takes a `sharedContext` beside its system prompt: data, not an instruction, of at most 32,768 characters. Each adapter puts it right after the system prompt. The Claude adapter sends both through a file in the run's private directory, so the text is in no process argument; the Codex adapter sends them as its developer instructions. The check that a response schema copies no source data covers it.
2. **A call about one entry sends its part of the rules that way.** The request holds the entry alone. The instruction, the model, and the effort stay. The rules are still cut at 24,000 characters of titles and text, and now also where the text as sent, with rule IDs and JSON marks, would pass the 32,768 of decision 1. Both the cut and the no-tool run read that bound from `PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS`, so many one-line rules make more parts, not a refused call. The longest part in lervo and axli was 25,705 characters, so their parts do not change. A call about one rule and several entries is as it was: its one rule is short.
3. **An entry with no path and no action waits until a session gets it.** This is an entry of one agent that no call asked about yet. Its agent's session start gives it out if it has room, and a prompt does when it names the entry's subject, a commit, or an anchor of it. It is due once its text reached a session after it was written, or at once while its agent's session starts do give such texts: one of them reached a session in the last three days. It waits marked `not_checked_yet` and counts as `waiting`, as in ADR-1079. A lesson that rose to a role or the project, an entry judged against some rules, and a held one do not wait for this.

`packages/adapter-contract/src/no-capability-json-invocation.ts` defines the shared context, `packages/repository-knowledge-runtime/src/agent-memory-canon-question.ts` says what a call shares, and `packages/repository-knowledge-runtime/src/agent-memory-canon-due.ts` decides who waits.

## What it is expected to do

Both shapes were run on 2026-12-29 through Claude Code on the 83 entries of ADR-0925 (60 random, 23 the check had held), with the rules cut as installed. A second judge confirmed each contradiction. All but 3 of the 1,182 calls ran on claude-opus-5-5.

| Rules stand                         | Runs | True contradictions | Wrong ones | Entries without an answer | Cost of a call, first run |
| ----------------------------------- | ---- | ------------------- | ---------- | ------------------------- | ------------------------- |
| In the request, as installed        | 3    | 14, 15, 15          | 2, 2, 2    | 0                         | $0.080 (96 calls)         |
| After the system prompt, as decided | 3    | 15, 15, 15          | 2, 1, 2    | 0                         | $0.018 (298 calls)        |

- The later runs repeat whole requests within the hour, which the cache holds in either shape, so only the first shows the cost for new entries.
- The runs as installed asked only about the 25 entries that some run had flagged, so their wrong ones are a lower bound.
- The first bar compared the wrong ones with two runs of 2026-12-27, which had none, and allowed 1.0 on average; the new shape gave 1.67. The runs as installed were then added, with a new bar written before them: at most one more wrong one than they give on average, and at least 13.5 true. The shape as installed gives more wrong ones now than two days before, so the difference is not the place of the rules.

**Calls.** A replay of the texts, rule changes, and deliveries of 2026-12-24 to 12-28, with one call every 30 seconds and no backlog:

| Per day, or share                               | lervo before | lervo after | axli before | axli after |
| ----------------------------------------------- | ------------ | ----------- | ----------- | ---------- |
| Calls                                           | 1,645        | 1,645       | 931         | 755        |
| Texts given to agents that were checked by then | 98.38%       | 98.38%      | 98.99%      | 99.05%     |
| First deliveries that were checked by then      | 1,355/2,100  | 1,355/2,100 | 237/413     | 235/413    |

The effect in an installed build is unknown until it is measured.

## Consequences

- `lervo agent memory show` counts as no delivery, as since ADR-1079. An entry read only that way keeps waiting, and the command shows that it was not checked.
- A rule whose text as sent passes 32,768 characters on its own is in no part, like one past 24,000 characters of text. The entries then stay partly checked with `rules_over_cap`.
- Two first deliveries of 413 in axli would have carried the mark that a check removes minutes later.
- The cache lasts an hour from its last use. The first call after an hour without one, and the first after a rule in the part changed, pays the whole price once.
- The check wrongly flagged 1 or 2 of the 83 entries in each run of either shape. This decision does not change that.
- Text after the system prompt has more weight with a model than text in a request. The rules are the owner's and already decide; the entry, which is not trusted, stays in the request.
- Other background calls still carry what they share in the request. How much that costs is not measured.
- After a rollback the older check asks as before. No record has to be converted, and no entry is asked again for this change.

## Alternatives

- **A daily limit.** It leaves entries unchecked without making one call needless.
- **Several new entries in one call.** On the same 83 entries, where 13.5 was the bar, calls with up to eight entries found 12, 11, and 9 true contradictions, with up to four 11, 12, and 11, and with eight entries and half the rules 12, 9, and 10.
- **Wait with every entry until it is read.** Rejected in ADR-1079: most entries are read, half of them within ten minutes.
- **Let an entry with some judgments wait for a changed rule.** Texts checked when given would fall in lervo from 98.38% to 98.24%.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-reader.test.ts`: an entry with no path and no action before and after its text is given, one with a path or an action, another agent's, the three-day edge, and one whose words changed after a session read them.
- `packages/repository-knowledge/test/agent-memory-canon-rule-parts.test.ts` and `packages/repository-knowledge-runtime/test/agent-memory-canon.test.ts`: many one-line rules, rules full of quotes, and a rule past a bound on its own.
- `packages/adapter-contract/test/no-capability-json-strategy.contract.ts`, run for both adapters: the shared context stands right after the system prompt. `packages/repository-knowledge-compiler/test/strategy-injection.test.ts` and `system-prompt-bound.test.ts`: it reaches the strategy and not the request, and its bound.
- On the installed build, one day in lervo and axli apart: calls, tokens written to and read from the cache for each, `waiting`, and the share of given texts that were checked, against 2026-12-28.
