# ADR-1118: Ask a promise again when its agent has opened a record since

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1131](1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) (the check reads the agent's 40 records changed last and those the message names, not all), [ADR-1138](1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) (the judgment reads no more than that of its conversation)
Amends: [ADR-0747](../0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (which records the check of a promise reads), [ADR-0854](../../../knowledge/store/turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (when a call is denied for a promise), [ADR-0945](../../../knowledge/store/turn-judgment/0945-count-what-both-paths-sent-back-and-what-followed.md) (what the counts tell apart), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md)
Related: [ADR-0955](../../../knowledge/store/turn-judgment/0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md) (asks the rule's state again the same way), pli_39d866fa10f805161508b71c, pli_629b6186

## Context

An agent that promises work no open record covers has its next tool call denied once (ADR-0747, ADR-0854). A review read the 29 calls denied for an agent's own words in two periods of 41 minutes on 2026-12-29. 15 of them were denied wrongly. Three of the 15 were promises that had a record:

- **Two promises had their record in another conversation.** The `Stop` reads the agent's records of the session's conversation only. ADR-0747 gives no reason for that but the words "as `lervo work list` shows them". The knowledge resident, which judges the same promises later, already reads every conversation.
- **One promise got its record 35 seconds before the judgment ended.** The call was denied 16 minutes after that. The judgment read the records as they were when the turn ended, and nothing looked again before the denial. From finding to denial, a turn's break took 214 seconds at the median and 21 minutes at most.

Cause: the check of a promise reads part of the agent's records, as they were at one moment, and the denial acts on it minutes later.

## Decision

### The check reads the records of every conversation

- **The judgment still reads one conversation.** An agent can hold hundreds of open records. In the `axli` project one agent had 10 in its conversation and 553 in all, and a check with all of them read 92,000 tokens where a check with the 10 read 3,500. The judgment runs at every `Stop`, so it reads the records of the session's conversation, as before.
- **The check of a named promise reads them all.** It runs only when the judgment names a promise. A record of another conversation is marked `elsewhere` in the evidence. The judgment's request leaves those out, and the check's request holds them without the mark.
- **The resident does the same.** A judgment entry names its conversation now, so the resident's judgment reads that conversation's records and its check reads them all. For an entry that names none, both read them all.

### A promise is asked again before a call is denied

- **What a send-back of a promise keeps.** Beside the quote: whose records were read (`agentId`), when the turn ended (`endedAt`), the last work change the records held (`through`), and every promise the check confirmed (`quotes`). It holds no title and no text of a record.
- **When it is asked again.** A tool call with such a send-back waiting reads the work changes after `through`. If the agent was brought a record since, one opened, handed over, or asked about in new words and not cancelled, the call runs. After its answer, a parked check (`promise_check`) asks each promise again.
- **Only a call that starts the check lets a promise wait.** The check starts after an answer of the context server, for a provider whose messages Lervo reads. A call the hook answers itself, or one of another provider, starts none, so it is denied at once and its text says that the records of now are unknown. One value, taken before the answer, decides both.
- **At most three times.** Each check lets one more call run, so an agent brought a record between every two calls would never be told. After the third check, a record brought since denies the call as unknown.
- **What it is asked with.** The records brought since, alone. A check already found that none of the others covers the promise, so the cost follows what changed.
- **What the answer does.** When every promise is covered, the send-back is marked `coveredAt` and denies nothing. When one is not, the next call is denied and quotes only the promises left.
- **A promise with no new record waits for nothing.** The next call is denied, as before, with no further check.
- **What is not known is said.** When the check gives no answer, when its claim is older than 120 seconds, or when the changes do not read within 200 ms, the call is denied. Its text says that Lervo could not check whether a record opened since covers the promise, and names why: `work_unreadable`, `transcript_unreadable`, `message_not_shown`, `check_unanswered`, `check_failed` for an error after the check took the promise, `check_unfinished` for one that never came back, `check_unavailable` for a call that can start none, or `checks_spent` after the third. The send-back keeps the reason of a check that ended without an answer as `unasked`.
- **A promise's send-back takes no later promise.** ADR-0854 adds a break found before delivery to a waiting one of the same rule. For promises this would drop the later one when a record covers the earlier, so each is kept.
- **It is its own count.** `covered` stands beside `undelivered` and `ruleEnded`, outside `sentBack`. The turn judgment keeps the violation, since it was right about the moment the turn ended.

## Rejected alternatives

- **Giving the judgment every record.** At every `Stop` of the agent above it would read about 90,000 more tokens.
- **Asking the check inside the denied call.** A check took 4.5 seconds at the median, and every tool call has a target of 200 ms.
- **Dropping the promise when any record was opened.** In 21 of 47 replayed cases the records opened since were for other work.
- **Matching record IDs in the message.** It would decide by pattern what words mean, and most of the promises name no ID.

## Evidence

The replay asked the real check of this build, on `haiku`, about the 64 promises of 2026-12-28 and 29 in `lervo` and `axli` that the installed judge had confirmed as having no record and whose message could be read again (70 confirmed). Each was asked three times, and a promise counts as broken when at least two answers say so.

| Records the check read                 | Promises | Still broken |
| -------------------------------------- | -------- | ------------ |
| Of the conversation                    | 38       | 26           |
| Of every conversation                  | 38       | 20           |
| Brought in the 15 minutes after, alone | 47       | 21           |

- **The first two rows** are the 38 promises whose agent had records elsewhere. For the other 26 the request is the same. Nine went from broken to covered in all three answers. Read by hand, each of the nine has an open record its words are about. Three went the other way, by one or two answers, with only unrelated records added.
- **The third row** is the promises whose agent was brought a record in that time. Read by hand, 25 of the 26 covered ones have a record that can fairly be read as theirs, and one does not. The 21 others stay broken, and the 17 promises with no record brought are never asked again.
- **Time at the hook.** On the real stores of `lervo` (588,556 events) and `axli` (495,807), at a load average of 28 to 33, the look took 4 to 7 ms at the median and 10 to 18 ms at the 95th percentile for a promise judged 15 minutes ago. For one judged four hours ago it took 26 to 34 ms and 45 to 164 ms, and for one judged a day ago 70 to 153 ms and 160 to 286 ms. A call with no promise waiting reads nothing.

## Side effects

- **A real break can be told later.** When unrelated records were brought since, the denial waits for one check, 4.5 seconds at the median and 9.3 at most in the replay, and for the call after it. When more are brought after each check, it waits for up to three.
- **A check costs more tokens in a project with many records.** Over the 38 promises it read 43,000 tokens instead of 29,000 on average. Judgments cost no more, and the resident's cost less.
- **The judgment can name a promise that another conversation's record covers.** The check then settles it with one more call.

## Limits

- **A changed record is not a new one.** A record whose done-when was rewritten since, with no words to the agent, does not cause another check.
- **The check can be wrong.** The replay shows answers that differ between runs of the same request. Which model checks is work of its own (pli_629b6186).
- **The turn's record keeps the violation.** `lervo knowledge rules violations` and the prompt's line on the last day still count it.
- **An older CLI** keeps the new fields, and denies a call for a promise already covered. It skips a `promise_check` in the record of judgment calls, so its cost lines leave that check out.
- **A covered promise is denied where no check can start.** How many calls the hook answers itself is not measured. All 239 send-backs of promises kept in `lervo` and `axli` are of Claude, whose messages Lervo reads.

## Verification

- **Tests.** With the real event store, send-back record, transcript, and delivery (`apps/cli/test/promise-asked-again.test.ts`): no new record denies at once and asks nothing; a covering record denies nothing, also when it is already finished; an unrelated one denies after the check; of two promises only the uncovered one is told; no answer and an old claim are told as unknown. The judgment's request holds no record of another conversation and the check's does, at the `Stop` and in the resident. A cancelled record brings nothing. Through the tool call's hook, a call the server answers waits and starts the check, and a call the hook answers itself and one of Codex are denied at once. A fourth check never starts, and two calls together start one. 30 faults put into the code one at a time each failed at least one test.
- **After install.** On one installed day, the promises denied and those marked `covered`, each read by hand, with the tokens of `promise_check` and the time from finding to denial.
