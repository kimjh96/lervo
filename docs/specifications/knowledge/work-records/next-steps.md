# Next steps named as records

Status: `accepted`
As of: 2026-12-06

[ADR-0731](../../../decisions/coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md): a turn names the records behind the next steps its last message states, or `none`.

## Naming

- `lervo work next <item-id>...` names up to 16 records, and `lervo work next none` names none.
- Each move takes the same with `--next`: `assign`, `done`, `ask`, `return`, and `drop`. The steps are written with the move, judged on the records as the move leaves them, and a refused step refuses the move. An assign with `--title` names the work it creates with `--next new`, since the command makes its ID; `new` anywhere else is a usage error. An assign with `--title` names the work it creates with `--next new`, since the command makes its ID; `new` anywhere else is a usage error.
- A named record must be open and bring the agent back:
  - its `with` is the agent;
  - or its `worker` is the agent and it has no result yet, such as work the agent asked a question about, which the answer brings back;
  - or its `requester` is the agent, whose result comes back to it.
- Any other record is refused with `work_next_not_yours`. An unknown one is refused with `work_unknown`. More than 16 distinct steps are refused with `work_next_too_many`, a usage error at the command line. Nothing is written for a refusal.

## The event

`plan.work.next` has these fields:

- `agentId` and `workspaceId`: the agent;
- `next`: 0 to 16 item IDs;
- `itemId`: the record the turn was for, or null;
- `providerSessionDigest`: the digest `lervo work` names the session by, or null;
- `occurredAt`.

It carries IDs only, never words. The ledger keeps the last one of each session digest (`nextNamed`), with its time. Without it, a turn's end cannot tell whether the turn named its steps.

## At the turn's end

The first `Stop` holds the turn once when all of these hold:

- the session's launch record names an agent of a conversation;
- the turn's prompt start was recorded;
- the repository writes work records (schema 22);
- the session named no steps at or after that start, and the agent handed Lervo no wait since then that still holds ([ADR-0730](../../../decisions/coordination/work-records/0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md)).

The reason asks the agent to:

1. name each step's record with `lervo work next`;
2. first record a step of its own with `lervo work assign --to <its agent ID>`, adding `--after <item-id>` when it waits for other work;
3. or run `lervo work next none`, then end with the same message.

The second `Stop` lets the turn end.

A check that does not finish within 3 seconds, or cannot read the launch records or the ledger, gives a reason that says so, `next_steps_deadline` or `next_steps_unreadable`, and is never passed as checked.

## Tests

- A record the agent holds and one whose result comes back to it are taken. Another agent's record, an ended one, and an unknown one are refused, and nothing is written.
- `none` is recorded as an empty list. A session's last naming counts only at or after the turn's start.
- An assign names the work it creates with `--next new`. A move with a refused step is refused as a whole. 17 steps are refused as too many.
- A conversation agent's turn that named none is held once. One that named steps or `none` ends. A session outside a conversation, a turn without a recorded start, and a repository before work records are not asked. A failed read is said.
