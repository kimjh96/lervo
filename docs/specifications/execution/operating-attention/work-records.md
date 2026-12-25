# Work records in the owner's list

[ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md) defines two item kinds of the [operating attention report](report-contract.md). They are the owner's list: what waits for the owner, and what no agent is doing although it should. The only words an item carries are those of its open question, and no event carries an item.

## `work_for_owner`

One item per open record of the project that waits for the owner or is not started. It carries `workItemId`, `title`, `reason`, `code`, `question`, the worker's `agentId` and `workspaceId`, and `since`, when the record last changed. It is non-blocking.

| `reason`              | Meaning                                                                                                                                                                                                                                                | How it goes on                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `question`            | The work asks the owner.                                                                                                                                                                                                                               | The owner answers the agent in its conversation.                                           |
| `stopped`             | The owner stopped it.                                                                                                                                                                                                                                  | The owner writes to the agent there.                                                       |
| `result`              | Its result went up to the owner.                                                                                                                                                                                                                       | The owner writes to the agent there.                                                       |
| `stuck`               | Nobody below the owner moved it.                                                                                                                                                                                                                       | The owner writes to the agent there.                                                       |
| `not_started`         | Its turn did not start and is not offered again. `code` says why; `unknown` means it may have been written.                                                                                                                                            | The owner writes to the agent there. Any later change of the record also removes the item. |
| `limited`             | A provider's usage limit that named no reset time.                                                                                                                                                                                                     | The owner writes to the agent there.                                                       |
| `waiting`             | Nobody has started it for ten minutes, although its agent is in no turn.                                                                                                                                                                               | By itself, when the app is connected.                                                      |
| `conversation_closed` | Its conversation is closed: launch records name it, and every one is retired. With none, as on a host that never ran it, it is not counted as closed. Closing a conversation checks its work first, so this is an old record moved in after it closed. | The owner tells an agent in an open conversation to take it over, or that it is dropped.   |

`question` holds what the record asks when its title does not say it: `{ "words": <text> }`, the words the asker gave with `lervo work ask` ([reach](../../knowledge/work-records/reach.md#a-question-goes-with-the-record-it-asks-about)). `{ "words": null }` means this host kept no words for it, so what it asks is unknown. It is `null` when a question record's title is all it asks, and for every other `reason`. The text report shows the words after the title, on one line. They stay on this host: they are read for the report and kept nowhere else.

`waiting` is `lervo_debt`, belongs to the room resident, and asks nothing of the owner. Every other reason is `action_required` with `actionOwner: user`, `requiresUserAction: true`, and consequence `owner_decision`. A limit with a reset time is not listed: it ends by itself.

## `work_records_unavailable`

One item per registered repository of the host whose records cannot be used, in every project's report, because a repository that calls nobody must not look like one with nothing to do. It carries the absolute host-local `path`, `reason`, and `code`.

- `inactive` (`lervo_debt`): its event history is not upgraded, so it has no work records. `code` is what holds the upgrade back, or `work_inactive` when nothing does. The core upgrades every registered repository when it starts and tries again at its next start, so nothing waits for the owner. The instruction gives the reason in plain words and names no command. With `work_inactive` Lervo has not tried yet, so it says that Lervo upgrades it the next time it starts, not that it could not.
- `unreadable` (`action_required`): the store does not open or read. `code` is the error's code, or `read_failed`. The owner asks an agent to look.

Both are non-blocking.

## Reading

The items are read from the ledger each time the report is made. Nothing is kept for them, and reading them changes nothing. A registry that cannot be read lists no repository.
