# Next steps named as records

Status: `accepted`
As of: 2026-12-07

[ADR-0731](../../../decisions/coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md): a turn names the records behind the next steps its last message states, or `none`.

## Naming

- `lervo work next <item-id>...` names up to 16 records, and `lervo work next none` names none.
- Each move takes the same with `--next`: `assign`, `done`, `ask`, `return`, and `drop`. The steps are written with the move, judged on the records as the move leaves them, and a refused step refuses the move. An assign with `--title` names the work it creates with `--next new`, since the command makes its ID; `new` anywhere else is a usage error.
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
- the turn's prompt start was recorded, which is its first prompt's when another came inside the turn ([names](names.md#a-name-without-work-stops-the-turn-once));
- the repository writes work records (schema 22);
- the session named no steps at or after that start, and the agent handed Lervo no wait since then that still holds ([ADR-0730](../../../decisions/coordination/work-records/0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md)).

The reason asks the agent to:

1. name each step's record with `lervo work next`;
2. first record a step of its own with `lervo work assign --to <its agent ID>`, adding `--after <item-id>` when it waits for other work;
3. or run `lervo work next none`.

The message is already shown, so the reason asks for no repeat: the agent takes the actions and ends with one short line that says they are done, because a provider may ask again when a turn ends without words. That line stands below the answer and holds nothing the owner must read ([ADR-0985](../../../decisions/knowledge/store/turn-judgment/0985-mark-the-answer-a-hook-held-and-ask-for-one-closing-line.md), amending [ADR-0878](../../../decisions/knowledge/store/turn-judgment/0878-end-a-held-turn-with-no-words-after-its-actions.md)). A hold by this check and by an unbacked `@Name` says that once. Every hold says it once at the end of the joined answer, and no hold of any kind asks for the message again ([ADR-0770](../../../decisions/knowledge/store/turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md)).

The first `Stop` also holds the turn once when a step the session named since the turn began is an open record that another agent holds, and no change of the turn reached that agent: no record was assigned, asked of, returned, or handed to it (pli_42fc216b). This reads the same `reached` list that backs `@Name`s ([names](names.md)). A change on any of that agent's records backs every step it holds. Steps the agent holds itself, and waits, are never listed. The reason names each record with its holder, as `<item-id> (with <agent-id>)`. It asks the agent to put a new ask on a record and name that record, or to record nothing and end when it only waits for that work as it stands.

No `Stop` reads a merge command. A record a turn's pushes were for lands when one of those heads reaches the default branch, and its holder is called once with the commit to give ([ADR-0789](../../../decisions/coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md), [what a record waits for](observed-waits.md#landing)). Before ADR-0789, the first `Stop` held a turn that ran `gh pr merge` while its record had no result commit ([ADR-0748](../../../decisions/coordination/work-records/0748-hold-a-turn-that-merged-while-its-record-has-no-result-commit.md)); a merge through GitHub's web interface, `gh api`, or an auto-merge was never seen.

The second `Stop` lets the turn end.

These checks (`apps/cli/src/next-steps-stop.ts`) read IDs, never words. A promise in the last message that no open record covers is judged by the turn judgment, which holds the turn once for it ([ADR-0747](../../../decisions/coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md), [delivery](../knowledge-store/delivery.md#judging-each-turn-against-the-rules)).

A check that does not finish within 3 seconds, or cannot read the launch records or the ledger, gives a reason that says so, `next_steps_deadline` or `next_steps_unreadable`, and is never passed as checked. A session whose agent cannot be read gives `session_agent_unreadable` the same way.

## The line a conversation is shown

Once a turn's end is saved, the core tells that session's conversation which records the turn named, with the line `work_next` through `core.notices`. Its parameters are `next0` to `next15`, one per record in the order named, each `<item-id> <requester> <holder> <title>`: the agent that gave the record and the agent that holds it, each `-` when a person does and `lervo` when Lervo does, which no agent ID can be (a core before pli_ea026e37 wrote `-` for Lervo as well), and the record's title as the turn ended, cut to 256 UTF-16 units with an ellipsis. A record the ledger does not know is left out. A line with none says the turn named `none`. The line carries the title so a conversation draws each step whole once the turn ends, instead of reading its title after the line shows and moving it; a core before this sent the item ID alone. When the turn named nothing but handed Lervo a wait, the wait's records are the steps. A turn that named none, whose start or session is not known, or whose ledger cannot be read, sends no line. The line shows nothing by itself and ends no turn. The core sends it only to a session host whose `turns.watch` says `nextSteps: true` with `notices: true`, because an app that does not know a code shows it as a warning ([turns the core starts](../../execution/product-surfaces/ade-core-link/turns-the-core-starts.md)). The ADE's session host no longer asks for it: its conversation drew the steps as they stood when the turn ended, so an old turn kept steps since closed ([Lervo ADE rooms](../../execution/product-surfaces/ade-rooms.md), "Next steps"). The line stays for any other host that asks, and the turn hold above does not depend on it.

## Tests

- A record the agent holds and one whose result comes back to it are taken. Another agent's record, an ended one, and an unknown one are refused, and nothing is written.
- `none` is recorded as an empty list. A session's last naming counts only at or after the turn's start.
- An assign names the work it creates with `--next new`. A move with a refused step is refused as a whole. 17 steps are refused as too many.
- A saved turn end sends `work_next` with the records named, each with its requester, holder, and title, `-` for a person, `lervo` for Lervo, and the title cut at 256 units, none for `none`, the records of a handed wait when nothing was named, and no line when nothing was; the core link drops it for a session host that did not say `nextSteps: true`.
- A conversation agent's turn that named none is held once. One that named steps or `none` ends. A session outside a conversation, a turn without a recorded start, and a repository before work records are not asked. A failed read is said.
- A step whose record another agent holds is held once when the turn left it as it stood, replaying 12:44Z on 2026-12-06. Naming the agent's own record beside it lists only the other. A step passes once the turn assigned, asked, returned, or handed work to its holder. An answer written before the turn began does not count.
