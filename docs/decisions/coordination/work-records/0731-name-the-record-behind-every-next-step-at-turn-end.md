# ADR-0731: Name the record behind every next step at the end of each turn

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (what a turn's end checks)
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

Every turn of a conversation's agent names its next steps as records, or names none. Lervo checks the records, never the words.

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

## Limits

An agent can name `none` and still promise in words. That is now its own recorded statement, and a report can count turns that named none.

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
  - each case that is not asked.
- The room block teaches it.
- The ADE shows the named records under a message. This is a follow-up for the ADE, which reads `plan.work.next`.
