# ADR-0747: Hold a turn whose last message promises work no record covers

Status: `accepted`
Decision date: 2026-12-07
Amended by: [ADR-0770](../../knowledge/store/turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (the hold asks only for a record), [ADR-0796](../../knowledge/store/turn-judgment/0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md) (a `Stop` judges no earlier turn's promise), [ADR-1118](promises/1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (the check reads the records of every conversation, and asks again before a denial), [ADR-1131](promises/1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) (the check names the covering record), [ADR-1138](promises/1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) (the judgment reads the conversation's 40 records changed last and those the message names)
Amends: [ADR-0731](0731-name-the-record-behind-every-next-step-at-turn-end.md) ("Lervo checks the records, never the words", and Limits), [ADR-0738](../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (open work, the check, and what counts as unfinished), [ADR-0700](0700-call-agents-only-when-work-changes.md) (item 2 of "The seven items")
Related: [ADR-0745](../../knowledge/store/turn-judgment/0745-judge-unchecked-turns-while-turns-run.md) (the resident judges unchecked turns), [next steps](../../../specifications/knowledge/work-records/next-steps.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [the replay](../../../evidence/quality/turn-promise-replay.md), pli_4a504f6d

## Context

ADR-0731 makes every turn name its next steps as records, and checks only that the records are named: "Lervo checks the records, never the words." Its Limits admit the gap: "An agent can name `none` and still promise in words." A turn can also name a real record and promise, in the same message, work that record does not hold.

On 2026-12-06 the product owner's own turn did that:

- At 16:41:43Z Yuna's last message named pli_c7d61ea2 as its next step, so the next-step check let the turn end.
- The same message promised more: "동시 쓰기가 실제로 맞게 합쳐지는지도 이번 수락 시험에서 같이 확인하도록 Juno에게 넣을게요. 지금 기록의 완료 조건에는 그게 빠져 있어서예요." It says it will add a concurrent-write check to Juno's acceptance tests, and that the named record's done-when leaves the check out.
- No record held the promise until 16:50:13Z, when Yuna created pli_b93b6f56. The message at 16:50:26Z put it right.

A promise with no record brings nobody back (ADR-0700). Only nine minutes passed here because Yuna noticed. Only the words show the promise, and code must not decide what words mean. The turn judgment of ADR-0738 already reads the turn's words and the agent's open records with a model, and checks each finding with a second call.

## Decision

### Lervo gives the turn judgment one requirement of its own

Beside the owner rules, the turn judgment is given one fixed requirement, `lervo_promise_records`: every promise in the agent's last message has an open work record that covers it.

- **What a promise is.** Work the last message says will happen after the turn ends:
  - work the agent says it will do;
  - work it says it will give, add, or send to another agent;
  - something it says it will report or bring back later.
- **What a promise is not.**
  - work the turn already did;
  - a question;
  - an offer that waits for the owner's answer;
  - work asked of the owner;
  - another agent's plan the agent does not say it will arrange;
  - what the agent will do only if a problem it has seen comes back.
- **What covers it.** An open record for that work, whether the agent holds it or gave it out. A record covers the work it exists for and every step that carries that work through to its end, whether or not its title or done-when names the step: waiting for checks or a review, updating or rebasing a branch, merging, filling in its pull request, reporting its result, closing or returning it, and handing its result to whoever its title or done-when names. The message ties a step to a record by naming the record, its pull request, a record that reviews it, or its work, anywhere in the message.
- **What does not.** A record does not cover a different result: a new deliverable, a check or change added to what the record delivers that its title and done-when leave out, or work added to another agent's record. When the message itself says a record lacks the work, that record does not cover it. Replayed over a three-hour team window, a text that defined only this half held 32 turns for steps of their own records, and a text that also left out steps the done-when does not name held 25. With steps and results kept apart, 8 of 145 turns were held wrongly (see Verification).
- **Only the last message.** Progress lines say what the turn is about to do inside the turn. A promise the judgment names in a progress line or an action is dropped by code before any check, so it never holds a turn.
- **It is not an owner rule.** Its text says so. It is never stored, delivered, or acknowledged as one, and its judgments never raise a rule's weight (ADR-0738).

### What the judgment reads

- **Open work with its done-when.** Each open record the turn is judged with carries its ID, title, state, and done-when, cut to 300 characters. Without the done-when, a record named for a broader goal looks as if it covers every piece of it, as pli_c7d61ea2 did.
- **The `Stop`'s records.** The agent's open records in the session's conversation, as `lervo work list` shows them.
- **The resident's records.** A judgment entry names its agent but not its conversation. The knowledge resident (ADR-0745) therefore reads every record the agent holds or gave out, in any conversation.
- **Records as the turn ended.** A turn judged after it ended is judged against the records open when it ended, read from the entry's `at`, and against the records opened since.
  - A record closes once, so the time of its last change is when it closed.
  - A record closed since the turn ended is read with the state "open when the turn ended": the promised step may be why it closed, and judging the turn without it would hold a promise the agent kept. The state says nothing of the close.
  - The requirement asks for an open record, and on 2026-12-08 the earlier state "closed after the turn ended" made the judgment read such a record as not open. Orin's 08:38Z turn, judged at 14:34Z with pli_78f848fe read that way, was held. Its replay with that state broke the promise in 2 of 3 runs; with the record as it was when the turn ended, and with "open when the turn ended", it kept it in 3 of 3.
  - A record closed before the turn ended is not read.
  - This applies to the resident and to a turn a second `Stop` judges whole again because its first judgment did not finish. The turn a `Stop` ends, and the stretch a second `Stop` judges after the hold, read the records as they are.

### A promise is checked against the same records

A named promise goes through the second, independent call of ADR-0738, with its own instruction. The call reads the last message, the quote, and the open records the judgment read, all as data. It answers `violation` only when the quote plainly promises work and no record covers it, and `no_violation` when it is not a promise, when a record can fairly be read as covering it, or when it cannot tell. From ADR-1131 it names the covering record instead, and code decides from that.

The decision in code is unchanged: a violation counts only when the check agrees, the quote is in the named message, and the requirement was given to this judgment.

### The turn is held once

A confirmed promise holds the turn's first `Stop` once, joined with every other check's reason, as any confirmed violation does.

- The reason says the turn broke Lervo's promise requirement, gives the requirement's text, and quotes each promise.
- It tells the agent to give each promise a record with `lervo work assign --to <agent ID> --title <text> --done-when <text>`, its own agent ID for its own work, and name it with `lervo work next <item-id>`. Since ADR-0770 it no longer offers writing the message again without the promise, since the message is already shown.
- The second `Stop` judges what the turn wrote after the hold against the records as they are then, and never holds again.

### Where the requirement is not given

- **A session no Lervo agent runs, or an agent outside a conversation.** It has no records to hold a promise.
- **A repository before work records are written.** No promise can have a record there.

In both cases the judgment is given the owner rules alone, and its entry records no requirement.

### New state

- **The judgment entry.** The requirement is one more rule result, with ID `lervo_promise_records` and the content hash of its text. A violation's quote and digests are recorded as for an owner rule.
- **`work_unreadable`.** A new `unchecked` reason: the turn was to be judged for promises and its open records could not be read. The `Stop` makes no call and records every rule of the turn `unchecked`, since a judgment against no records would name every promise. The resident leaves the entry as it was for a later cycle. The reason holds no record content. It means the turn's promises and rules are still to be judged, never that they were kept (rule_71ba2fb3).
- **`owner_rule_violated`.** An item for this requirement says the agent ended a turn promising work no open record covered, and tells it to give each promise a record.

No new event and no new provider call per turn are added.

## Rejected alternatives

- **Storing each promise.** A promise record written from the words would be a second, unchecked copy of the work records, and an agent would keep two lists. The record that covers the promise is the work record itself.
- **A separate judgment call for promises.** The turn judgment already reads the same last message and open records. One more subject in the same call costs only the requirement and the done-when text.
- **A word or pattern check for future tense.** The owner ruled out judging model output by keyword, and a Korean "-ㄹ게요" or an English "will" mark plans inside the turn as often as promises after it.
- **Judging promises in every message of the turn.** Progress lines are steps of the turn itself. Only the last message is left standing when the turn ends.
- **Holding until the promise has a record.** Every turn-end check holds once. A second hold on a judgment whose wrong-hold rate is still measured would teach agents to ignore it.

## Consequences

- **Every judged turn of an agent with a conversation** carries one more subject: the requirement's text, about 1,600 characters, and the open records' done-when, at most 300 characters each. Yuna's 24 open records at 16:41Z came to about 10,400 characters of open work.
- **A turn that promises work with no record** is held once and costs one more round, usually a `lervo work assign` and a short message.
- **Some turns are held wrongly.** In the replay, 8 of 145 team turns were held for a merge, a branch update, or a wait whose record the judgment could not find, mostly because the message named only a pull request that no record names. Each costs one round. Two promises the hand labels call missed ended.
- **ADR-0731's limit narrows.** A turn can still name `none` and promise in words, and that turn's first `Stop` is now held for the promise too. ADR-0731 itself still reads no word.
- **ADR-0700, item 2.** "The AI guess of promises, its check, and waking the holder" was rejected as "Nothing". The guess and its check now run inside the existing turn judgment, for the last message only. Waking the holder is still nothing new: the record the agent creates wakes it, as any record does.

## Verification

- **Tests.**
  - The requirement's recorded hash is its text's, and it is frozen.
  - A promise named in a progress line or an action is dropped before any check. An owner rule's break is checked wherever it is named.
  - The 16:41Z turn, word for word, with pli_c7d61ea2 as its only open record, is held once with the promise quoted and the requirement's text. Its check reads the last message, the quote, and the same records.
  - After pli_b93b6f56 is created, the second `Stop` records the turn kept and ends it.
  - The same turn with both records ends with no check.
  - A session with no agent, and a repository with no work records, are judged without the requirement.
  - Records that cannot be read leave the turn `unchecked` (`work_unreadable`) with no call.
  - The resident gives the requirement and the agent's open records, makes no call when the records cannot be read, and gives no requirement where there are none.
  - The resident's records name who has the move. A record closed after a turn ended is read for that turn as open when it ended, and not for a turn that ended after it closed.
  - A second `Stop` that judges a turn whole again, after its first judgment did not finish, reads a record closed since the turn ended as open when it ended, and the turn's promise is kept.
  - The resident, on a real work ledger, judges a turn whose promise's record closed before it judged the turn, and the turn is kept. A record closed before the turn ended is not given.
  - A first `Stop` judges no earlier turn (ADR-0796), so it reads no record closed since an earlier turn ended.
- **Replay.** `scripts/evaluation/run-owner-rule-turn-judge-replay.mjs --promise` replays real turns against the requirement alone, with each agent's open records as they stood at the turn's end. [The replay page](../../../evidence/quality/turn-promise-replay.md) records the 16:41Z turn, the 16:50Z correction, and every team turn from 15:00Z to 18:00Z on 2026-12-06. With the text above, the 16:41Z turn was held in 5 of 5 runs and the correction ended in 3 of 3. The window held 15 of 145 turns: 8 for work an open record covered, 4 for promises with no record, and 3 the labels leave unsure.
- **After install.** One day of judgments after the release: every confirmed promise is read by hand, and the share that a record did cover is reported as the wrong-hold rate.
