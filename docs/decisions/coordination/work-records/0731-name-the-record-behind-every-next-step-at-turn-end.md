# ADR-0731: Name the record behind every next step at the end of each turn

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (what a turn's end checks)
Amended by: [ADR-0747](0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (promises in the last message), [ADR-0770](../../knowledge/store/turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (no hold of any kind asks for the message again), [ADR-0878](../../knowledge/store/turn-judgment/0878-end-a-held-turn-with-no-words-after-its-actions.md) (no closing line after a hold)
Amended by: [ADR-0985](../../knowledge/store/turn-judgment/0985-mark-the-answer-a-hook-held-and-ask-for-one-closing-line.md) (a hold asks for one short closing line)
Related: [ADR-0730](0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (a wait the agent hands Lervo), [work record names](../../../specifications/knowledge/work-records/names.md), [next steps](../../../specifications/knowledge/work-records/next-steps.md), pli_a0cabb24

## Context

An agent writes "I will …" in its last message, and nothing brings it back to do it. On 2026-12-06 the product owner did this in at least four turns:

- "멈춘 일이 보이면 제가 바로 다시 움직이게 할게요" (05:38Z)
- "제가 확인해서 따로 정리해 드릴게요" (05:45Z)
- "기억 개편이 끝나면 하나씩 확인해서 정리할게요" (05:45Z)
- "설치가 끝나면 세션 호스트 재시작을 부탁드릴게요" (several turns)

None of these had a record. A promise that waits on work given to another, such as "시안이 오면 보여 드릴게요" after assigning the design, was kept, because that result comes back to its requester as a turn.

There are two causes, read from the code and the event store:

1. A turn's end checks only the record the turn was for (`endWorkTurn`). If that record did not move, the work is given again. Nothing checks a step stated beyond that record. In a turn that only answers the owner, nothing is checked at all.
2. The ledger already lets an agent give work to itself (`toSelf` in `assignWork`), and with `--after`, after other work. Self-assigned records so far:

   | Agent | Self-assigned records |
   | ----- | --------------------- |
   | Haru  | 73                    |
   | Juno  | 37                    |
   | Noel  | 35                    |
   | Yuna  | 2 (none on 12-06)     |

   The room block never says to do this: it teaches giving work to others only.

ADR-0700 removed guessing promises with an AI call, so a check may not read the words.

## Decision

Every turn of a conversation's agent names its next steps as records, or names none. Lervo checks the records, never the words. The words of the last message are read only by the turn judgment, for promises no open record covers ([ADR-0747](0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md)).

- **What counts as a next step.** A next step is an open record that brings the agent back:
  - work it holds;
  - work it gave out whose result comes back to it as requester.

  Any other record is refused with `work_next_not_yours`, and more than 16 steps with `work_next_too_many`. Nothing is written for a refusal.

- **How a step is named.** A step is named on a move: `--next <item-id>...` or `--next none` on `lervo work assign`, `done`, `ask`, `return`, and `drop`.
  - The steps go in the same write as the move. An assign that creates work names it with `--next new`, since the command makes its ID.
  - A refused step refuses the move.

  A turn that makes no move names its steps with `lervo work next <item-id>...` or `lervo work next none`. A wait the agent handed Lervo in the turn (ADR-0730), while it holds, names a step by itself, since it brings the agent back.

- **Recording a step of one's own.** A step of the agent's own that has no record yet gets one first, with `lervo work assign --to <its own agent ID>`. A step that waits for other work also gets `--after <item-id>`.
- **The turn's end.** The first `Stop` of a turn whose session named no steps since the turn began holds the turn once, beside the hand-over and reconciliation checks. The second `Stop` lets the turn end, as they do.
  - A turn whose start was not recorded is not asked.
  - A session outside a conversation is not asked.
  - A repository before work records are written is not asked.
  - A check that cannot finish says so and is never passed as checked (rule_71ba2fb3).
- **What is recorded.** `plan.work.next` records the agent, its conversation, the records named (empty for none), the turn's record, and the session digest. It holds IDs only, never words. A surface shows the named records under the message, beside the backed `@Name`s (rule_5a63f674), so the owner can set what was said against what was recorded.
- **The room block** says the same in one sentence, with the self-assignment command.

## Amendment: a step another agent holds needs a change that reached it

Decided on 2026-12-06 for pli_42fc216b, from the event store:

- At 12:45:00Z the product owner named pli_3cbb8943 as a next step and wrote that Haru would check something on it.
- Haru held that record. It had last changed at 11:16:48Z, so the turn that began at 12:44:56Z changed nothing on it, and nothing reached Haru.
- The check passed, because the record's result comes back to its requester.

A record named as it stood is only earlier work. It cannot carry a new ask of the agent that holds it.

- **The rule.** A named step whose open record another agent holds passes only when a change of the same turn reached that agent: work assigned, asked of, returned, or handed to it. This is the same `reached` reading that backs a turn's `@Name`s ([names](../../../specifications/knowledge/work-records/names.md)). A change on any of that agent's records backs every step it holds.
- **The turn's end.** Otherwise the first `Stop` holds the turn once and names each such record with its holder. The agent puts the new ask on a record, or, when it only waits for that work as it stands, records nothing and ends.
- **What passes as before.** Steps the agent holds itself, and waits it handed Lervo, pass without this check.
- **The cost.** A turn that waits on another agent's work and changes nothing for that agent costs one more round. No word is read, so a wait and a new ask in words look alike here. The second `Stop` keeps the wait open.

## Amendment: a held turn does not write its message again

Decided on 2026-12-07 for pli_f04ac257. Each hold above, and the hold of a `@Name` no work backs ([names](../../../specifications/knowledge/work-records/names.md)), told the agent to end again with the same message. The conversation already shows every message of the turn, so the room showed the message twice. The repeat was asked for because a call carried only the message the turn ended with: without it, the agent called after the hold would get the short line that ended the turn.

- **The hold.** A hold from these record checks says once that the last message is already shown, and asks for nothing more; since [ADR-0878](../../knowledge/store/turn-judgment/0878-end-a-held-turn-with-no-words-after-its-actions.md) it allows no closing line. It never asks for the message again. Since [ADR-0770](../../knowledge/store/turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), the same holds for an owner rule the turn broke: no hold asks for a message to be rewritten.
- **The words a call carries.** A call now carries each earlier message of the turn that ended a model answer or names another team agent with `@`, then the message the turn ended with, each once ([work records](../../../specifications/knowledge/work-records.md)). So the agent called after the hold gets the message the hold followed, named or not, and a turn that ends on the same words carries them once.
- **Which message ended an answer.** The provider adapter tells it. A Stop hook runs after the model stopped its answer, so the held message is the one the model stopped with `end_turn`, not one before a tool call. Claude Code reports it on the stream (`takeAnswerEnds`, `HostedAnswerEndReporting`) and marks it on the transcript (`endsAnswer`). Bora found on #1353 that an answer without `@`, such as "please review #1353" with no name, was dropped from the call when only `@` kept a message. Codex runs no hosted hooks, so no hold of its turns shows a message first.

## Limits

An agent can name `none` and still promise in words. That is now its own recorded statement, and a report can count turns that named none. Since [ADR-0747](0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md), the turn judgment holds such a turn once for each promise in its last message that no open record covers, whatever steps it named.

## Consequences

- A turn that names no step costs one more round once, which is the same cost as the hand-over check. A turn that moves its record names its steps in the same command, so it costs nothing more.
- No AI call is added, and no word of a message is read.

## Done when

- The event, the `--next` option, `lervo work next`, and the `Stop` check ship with tests for:
  - a refused step;
  - a step an assign creates, named with `--next new`;
  - too many steps;
  - `none`;
  - a turn that named none being held once;
  - each case that is not asked;
  - a step held by another agent that the turn left as it stood, replaying 12:44Z, being held once, and one the turn changed for that agent passing.
- The room block teaches it.
- The ADE shows the named records under a message. This is a follow-up for the ADE, which reads `plan.work.next`.
