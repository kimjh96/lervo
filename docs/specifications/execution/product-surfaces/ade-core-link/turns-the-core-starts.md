# Turns the core starts

Status: `proposed`
As of: 2026-12-02

Part of the [core link](../ade-core-link.md), for [ADR-0700](../../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md).

## Why

A turn for an agent used to ride the answer to something a session wrote. While every agent was idle there was no answer, so work that became ready, such as after a usage limit reset or a restart, did not start until somebody wrote.

## Messages

| Message           | From         | Fields                                                                                                         | Meaning                                                              |
| ----------------- | ------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `turns.watch`     | session host | `id`, `running`, `unknown`, `messageIds`, `notices`                                                            | Send me each turn you start by yourself. Answer: `core.result`       |
| `core.turns`      | core         | `deliveries`, 1 to 16, no `id`                                                                                 | Start these turns, as if a decoder's answer carried them             |
| `turns.report`    | session host | `id`, `deliveryId`, `outcome` (`written`, `returned`, `unknown`), `sessionId` with `written`, `code` otherwise | How that turn, or that message of the owner's, went                  |
| `decoder.send`    | session host | `messageId` beside its fields                                                                                  | The number of the owner's message                                    |
| `decoder.answer`  | session host | `messageId` beside its fields                                                                                  | The number of the owner's answer to a question                       |
| `core.notices`    | core         | `notices`, 1 to 16, no `id`                                                                                    | Show these lines in their conversations now                          |
| `message.read`    | session host | `id`, `messageId`                                                                                              | The whole of a kept message. Answer: `core.result` with `text`       |
| `session.stopped` | session host | `id`, `sessionId`                                                                                              | The owner pressed stop there. Answer: `core.result` once it is saved |

A delivery has the fields it already has: `deliveryId`, `workspaceId`, `agentId`, `sessionId` (null: the agent joins), and `text`.

## Rules

1. **Asked for first.** The session host sends `turns.watch` only to a core whose `workspace.list` advertises it, once per resident process. The core writes `core.turns` only after that, because an older session host ends the link on a message it does not know.
2. **What already waits comes at once.** `turns.watch` names in `running` every session whose turn runs now, so the core knows which turns were cut off and gives each of those once more. A session of which the session host cannot tell goes into `unknown`: its work is not started again, and the owner's list shows it. The session host makes both lists and sends the request as one step, with no turn written in between, and reports a turn it writes later after the request. The core takes as cut off only turns that were recorded as given out when the request arrived, and it handles what arrives in order. On `turns.watch` the core sends every due turn that was not reported `written`. `core.turns` may come before the answer.
3. **One turn, one ID.** A `deliveryId` is made from the record and its revision, so the same turn has the same one after any restart, and from two cores that overlap during an upgrade.
4. **Saved before it is written.** The session host saves the `deliveryId` and the session it is for on disk, then writes the turn, then reports `written`. A session host that starts and finds an ID saved and not reported looks for that turn in the conversation's own record first:
   - it is there: `written`, and the turn is not written again;
   - it is not there: the turn is written;
   - it cannot tell: `unknown`, and nothing is written.
5. **The core records a call when it is reported `written`,** and not when it was sent. A turn that never came back is offered again on the next `turns.watch` and when another turn becomes due.
6. **A turn returned** is offered once more. Returned again, or `unknown`, it stays in the owner's list with its `code`, and the owner can start it again. `owner_stopped` is never offered again by itself.
7. **A stop.** The session host sends `session.stopped` when the owner presses stop, whether a turn runs or not, before it asks the provider to stop and before anything the owner writes next. The core holds that agent in that conversation from the moment it receives it. Only the owner's next words there end it. The end of the stopped turn, which may come late, stops nothing again.
   - The core saves it, tries once more when that fails, and then answers `core.failed` with `work_stop_unsaved`. It still holds the agent until it ends.
   - The session host keeps a stop that was not answered or not saved, shows that, and sends it on the next link before `turns.watch` and before anything else. It drops it once saved.
   - To a core that does not advertise `session.stopped` it sends nothing new; that core takes `decoder.interrupt` for the stop.
   - The core leaves out every turn of a stopped agent. The session host returns a turn that waits there when the owner presses stop as `owner_stopped`.
8. **Every message has one number.** A turn the core starts has its `deliveryId`. A message of the owner's has a `messageId`, `msg_` and 24 hex digits, which the app makes when the owner sends it in the app and puts on its `decoder.send`. The app numbers what the owner wrote there and nothing else, so the core reads no text to tell whose it is. The first message of a new conversation has one too. A message sent once more after it came back has a new number.
   - The core keeps the number, the words, and whose they are on disk before it answers `decoder.send`. The record the message makes has the same hex digits (`pli_`).
   - `turns.report` says how it went, with the number as `deliveryId` and always with `sessionId`:
     - `written`: the provider has it;
     - `returned`: it reached no provider, and the app gave the words back to the owner. The core takes back what the message alone made. A record it joined stays, calls nobody, and is in the owner's list (`message_returned`);
     - `unknown`: nobody can tell. Its record calls nobody, and the owner is shown the beginning of the words (`work_message_unsure`, with `text` and the message's number as `message`; `message.read` gives the whole).
   - A session with nothing left that was given to it runs no turn. Without this the core took the end of the next message's turn for the end of one that never was, and the agent stayed busy for good.
   - A report may come late, also after the next turn's end. It ends no stop, and the core then judges that end as the next turn's. The session host still sends it as soon as it knows, and before what it writes next to that session when it can.
   - The same holds for a turn: a call that was recorded when it was written and is then `returned` is not taken as given any more.
   - On a new link the session host reports what it knows of the owner's messages **before** `turns.watch`, as it tells of a stop. The core judges what a core before it left only after that, so it never says that nobody knows of a message whose words went back.
   - A message the core did not answer, as when it ended meanwhile, may be sent again with the same number. It is the same message and makes one record, and its agent gets it then.
   - Used only with a core that advertises `decoder.message_id`. The session host then says `messageIds: true` in `turns.watch`, and the core takes a text without a number as not the owner's. With an older app it tells the owner's words as before.
   - The owner's answer to a question with choices (`decoder.answer`) has a number too. It goes to the turn that asked, so it makes no record.
   - What has a number is the owner's, and is what the owner's rules are read from: the core keeps it, with the number and, for an answer, the question the owner saw. No text without a number in an app's conversation is kept for a rule, whatever it looks like. With an older app that is every text. A text given to a session in a terminal is kept for no rule either: a program's notice, a nested AI's prompt, and a teammate's words arrive the same way. The owner's list shows how many there were (`terminal_texts_unread`), and the owner states a rule in the app or with `lervo knowledge instruction intake`.
   - The words are held before the message goes to its agent, and tried once more. When that fails the agent still gets it, and the conversation shows `owner_words_unsaved`. They become a rule candidate only when `turns.report` says `written`, also when the report comes before they are held, as when holding outlasts the app's wait: the core keeps the report by the number for a day and settles the words once they are held. A message that comes back as `returned`, or of which nobody knows (`unknown`), is never queued, so nothing is taken out while the knowledge cycle reads the queue. The report is passed on whatever becomes of the words; when queuing them fails, the conversation shows `owner_words_unsaved`. Held words wait at most seven days, at most 64 of them; those given up are counted in the owner's list (`owner_words_dropped`), never dropped without a trace, and so are the words of an `unknown` message and words the capture queue turns away as too large.
   - `pressedAtMs` on `decoder.send` is when the owner pressed Send, sent only to a core that advertises `decoder.pressed_at`. The core keeps it with the number, so a wait before it came here can be told, and it is when the owner said the words for their rules. A time ahead of the core's own is not taken.
9. **A line for a conversation goes out at once.** `core.notices` carries `sessionId`, `code`, `parameters`, and `createdAtMs` for each line, to a session host that says `notices: true` in `turns.watch`, which it says only to a core that advertises `core.notices`: a core that knows message numbers but not this field ends the link on it. Before, a line rode the answer to what a session wrote, and a stopped agent writes nothing, so "your stop could not be saved" might never show. To an older session host a line still rides an answer. Each line is sent once. A value is at most 256 UTF-16 units, cut between characters with an ellipsis, because one the link does not take ends the link. One line, `work_mentions`, shows nothing and ends no turn: it carries the backed names of the turn's last message ([work records](../../../knowledge/work-records.md), "A name that shows a hand-over").
10. **No polling.** Neither side asks again on a timer. While a core does not answer, the interface shows that messages wait.
11. **An older session host** never asks. Its turns ride decoder answers as before, and the owner's list shows those that wait with nobody writing.

## In the session host

- **Saved.** The session host keeps in `turns.json` how far each turn came: `asking` before the core hears of it, `writing` before the provider gets it, and `written` once the provider has it. It forgets a turn when the core took its report, or at once when the turn reached no provider. Each save is tried twice. A turn it cannot save goes back as `turn_not_saved`, and the core never hears of it as running.
- **Cut off.** Rule 4 asks for the conversation's own record. A stored message names no `deliveryId`, so the record cannot show which turn it was. A turn saved as `written` is reported so. One that was `writing` is `unknown` with the code `cut_off`. One that was `asking` reached no provider, so it is forgotten and starts when the core offers it again.
- **The owner's messages.** The session host gives a number to each `session.send`, to the instruction of a `workspace.start` or `room.join` the interface sent, and to nothing else. A delivered turn, also as a session's first, and the instruction of a conversation that another command left to open have none. The owner's choices for a question go by `decoder.answer` with a number of their own.
  - The number is made when the message leaves for the core, so a message sent again has a new one. A message is saved as `writing`, `written`, or `returned`, the last until the core took the report. One that cannot be saved still goes out: the core has its words.
  - `returned` (code `message_not_written`): the core gave nothing to write, the owner pressed Stop first, or the provider took nothing. The request fails, and the interface puts the words back in the reply card. A conversation's first message has no card to go back to, so the conversation shows it with `message_not_given`.
  - The session host never sends a message again by itself.
  - `decoder.send` carries `pressedAtMs`, for a core that advertises `decoder.pressed_at`, when the message reached the session host; one written while a turn was being stopped may go out later.
  - On a new link the session host first reports what the core may not have heard of the owner's messages, as it tells of a stop, and only then sends `turns.watch`, with `messageIds: true` to a core that advertises `decoder.message_id` and `notices: true` to one that advertises `core.notices`.
  - A line from `core.notices` goes to its conversation at once. A conversation that does not run keeps it in `turns.json` and shows it when it starts.
- **The owner's stop** reaches the provider at once and waits for nobody:
  - The stop holds in the session host from the moment it arrives. It sends `session.stopped`, and writes the provider's stop bytes when a turn runs. Saving the stop and the core's answer follow.
  - `session.interrupted` answers once the turn is seen to have ended, by itself or with its provider, or at once when no turn runs. A turn that runs on although its provider was to be ended fails the request with `session_stop_timeout`. Nothing says stopped before.
  - The bytes come with the opening of the decoder (`decoder.open` with `stopInput`, for a core that advertises `decoder.stop_input`), so they are there while the core is slow or gone, and while the session itself waits for the core. With an older core the session asks for them with `decoder.interrupt`. The two seconds below count there too.
  - The core that hears `session.stopped` marks the session's decoder, so the turn's end reads as stopped.
  - A message of the owner's that waits for the core when the owner presses Stop is not written. It fails, and the interface gives its text back. The owner's words lift the stop when they arrive, not when the session gets to them. A message written while the turn is being stopped waits until the turn ended, since a provider that does not stop would end with it. Every reply, this one too, stays in the reply card until the agent takes it: the card reads only meanwhile, Enter and send do nothing, the words show dimmed and stay in the saved draft across a restart, and the working line says "Sending your message", or "Starting the agent" for one written during a stop. Stop stays available. The interface numbers the reply itself (`session.send`'s `messageId`) and keeps the number beside the draft. After a restart the card reads only until `message.check` says what became of it: `written` empties the card, `returned` and `absent` give it back, and `unknown` gives it back with the line that nobody knows whether the agent got it. The session host keeps what became of each message after the core heard of it, in `turns.json`, and answers a message it is still giving its agent once that ends. A reply that comes back stays in the card.
  - **Nothing given yet.** A turn whose message the core is still asked for has nothing in the provider. The stop gives up that asking, the message goes back, and the provider is neither asked to stop nor ended, however long the core takes.
  - **Still being written.** A message the session host is writing may be in the provider in part, and a provider that does not read its input holds the write up. Such a turn is stopped like one the provider has: the provider is asked to stop once the write ends, and when the two seconds pass first, it is ended with the message, which goes back as not written. The stop is answered only once the turn ended or the provider was.
  - **Two seconds.** They count from the press, whatever else waits, and only for the turn that ran then. A turn that ended, or one that started since, is not touched, and a session at rest is never ended. When that turn still runs, as far as the session host knows, the provider is ended with SIGKILL together with what it started: its children, theirs, and every process in a process group the provider or one of those leads. The provider leads a group of its own from its start. A process is recognized by its number and start time, so a later one of the same number is spared. The session host is never ended, and neither is a program Lervo runs behind a session ([below](#programs-lervo-runs-behind-a-session)) or what it started. A process that left the group after its parent ended cannot be recognized and is not ended.
  - **What shows.** Nothing says stopped before it is known. The session ends when the provider is gone, not when its output closes, which another process may hold open. The conversation then shows `turn_stopped`, `stopped_with_work` when processes it started were ended and are gone, or `stopped_work_left` when some still run or the provider had reported background work and none was found.
  - The app opens an ended session again with the owner's next message, and sends that message once.
  - A stop the core did not save stays marked so in `turns.json`. The conversation shows `stop_unsaved`, or `stop_unkept` when it could not be written to disk either. The next process hears it before `turns.watch`, with no message for a provider in between. One the owner ended by writing is not told any more.
  - Turns of a stopped session also go back in the session host, as a second guard, when a core ever sent turns to it, because an older core would lose them.
- **Codes** of `returned`: `owner_stopped`, `session_ended`, `turn_refused` (the core gave nothing to write), `turn_not_saved`, or the code of a join that failed.
- **Running.** `turns.watch` names in `running` each native session between a turn's start and its end, and in `unknown` every terminal session that runs, because a terminal does not say. A turn counts as running before the core hears of it. While the stops the last process did not save and the lists are queued for the process, no message for a provider is queued. Nobody waits for an answer meanwhile, so a slow core holds up no message.
- **Reaching the core.** The session host reaches the core when it starts, with no window open, and again when the process that sends turns ends. A core that keeps ending is started again at most once a minute, each time because it ended. A core that cannot start is tried at once and after 1, 2, and 4 seconds; then it waits for the next request. The session host then sends the `notice` `core_unreachable` to every `sessions.watch` connection, and once more when the core is reached. The sidebar footer shows "Lervo could not start" with Try again, which asks for `workspace.list` and so starts the core.
- **A core that does not answer.** Waiting turns are tried again when a resident process first answers, or when a turn of their session finishes. A core that stays connected and silent keeps them waiting until it ends. The conversation shows `turns_waiting` once for each outage, until `turns_waiting_over`, which shows nothing itself.
- **The whole message.** A `work_message_unsure` line carries the beginning of the message and its number as `message`. Lines with the same number show as one. Where the whole message can be read, the line opens, and the interface asks for the whole of it with `message.read`, which the session host passes to a core that advertises `message.read`; the interface sends it only to a session host from 0.19.0 on. Until the answer comes, or where it cannot, the line shows the words it carries.
- **One event shows one line.** Of `stop_unsaved`, `work_stop_unsaved`, and `stop_unkept` about one stop, the interface shows the one that says the most. `work_message_unsure` shows once for each message until the owner writes there. `work_inactive` shows once for each conversation; with no `reason` it says that the upgrade runs, and with one that it failed.
- **Reports** go out in order, each sent as soon as it is known and without waiting for the answer to the one before, only to the process that sends turns. One it did not take is made again once the next process sends turns.

## Programs Lervo runs behind a session

A provider's hook starts programs of Lervo's that may serve other agents too. Each carries `LERVO_BACKGROUND=1` in its environment, and so does what it starts. A session host that ends a provider leaves every program with that mark, and what came from one; it goes by no name and no path. macOS hides the environment of its own programs, such as `/bin/zsh`, `/bin/sh`, and `/bin/sleep`. One that cannot be read is ended when its parents reach the AI with no marked program between, and left otherwise. One whose parent is not known is left, and the conversation says that something may be left. `ps -wwE` shows the environment of the owner's other programs.

## What cannot be saved or read

Each is tried once more. Then the conversation shows it, and nothing is dropped.

| Line                                      | What could not be saved                                      | What holds meanwhile                                                                         |
| ----------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `work_stop_unsaved`                       | The owner's stop, also where the conversation cannot be read | The core starts nothing there, and the session host tells of the stop again on the next link |
| `work_message_unrecorded`                 | The record of the owner's message                            | The words stay on disk, and the next core records them                                       |
| `work_call_unrecorded`                    | That an agent was given its work                             | The session host's own list says that it was                                                 |
| `work_turn_unrecorded`                    | What a turn's end does to the records                        | The turn counts as given and not ended; the next core gives the work once more               |
| `work_inactive`, with `reason` when known | Anything: the repository has no work records yet             | Once in a conversation; each start of the core tries to upgrade it                           |

A session without an agent's conversation has no records. That is only a readable answer: where the launch records or the list of repositories cannot be read, the conversation is unreadable, and not none.

## Failure meaning

- The link ends: both sides start over, and the session host asks again.
- `command_unsupported`: this core starts no turns by itself.
- `work_stop_unsaved`, for `session.stopped`: the stop holds in this core and could not be saved.
- `turn_unknown`, for `turns.report`: the core has no such turn, or the message's session is in no conversation. The session host forgets it.

## Privacy

`text` is what a delivered turn already carries. A number names no one and says nothing of the words.
