# Work that reaches its agent where it works

Status: `planned`
As of: 2026-12-04

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). Work moves only through records, never by reading names or phrases in messages. This page closes two gaps found on 2026-12-03 (Yuna's item pli_98646d07): a change to an agent's record did not reach the conversation where that agent was working, and work that waited for the owner's answer had no record to wait for. It also closes a third, found on 2026-12-04 (pli_293d7c2c): the agent that asked the owner could not take back a question that no longer needed an answer.

## A change reaches every session of its agent

A record names one agent and one conversation. An agent often works in another conversation of its own at the same time, such as a sub-conversation it opened. Before this, a change to its record reached that other session only when the record was the one its turn was for.

On 2026-12-03 at 17:06Z Yuna gave Juno and Eren a merge freeze in the main conversation (pli_4b8f36ae, pli_c823ce2f). Both were working in sub-conversations (Juno in wsp_19a6e682 and wsp_7e9f275e, Eren in wsp_711e1041). At 18:17Z Yuna dropped both records to lift the freeze. A drop calls nobody, and neither record was a turn's record in those sessions, so neither session heard of it. Yuna had to assign new work into each sub-conversation at 18:58Z and 19:11Z.

**The rule.** The pre-tool hook of a session of an agent tells it, once, each change somebody else made to one of that agent's records, in any conversation of the project, other than the record its turn is for, which keeps its own line. A change is told when:

- the agent is the record's worker, and the change dropped it, put it aside, or the owner stopped it; or
- the record is in another conversation of the agent and the change left it with the agent there, as an assignment, an answer, a send-back, a result, or work that became ready does. The line says that it waits there; the call goes to that conversation as before.

A record the requester closed after the agent's result is not told. Neither is a record handed to another worker, because the record no longer names the agent; the session whose turn is for it is told, as before.

Every running session of the agent is told, so Juno hears the lift in both of its sub-conversations. The line lists at most six records, newest last, and says how many more changed:

```text
Lervo work of yours changed:
- pli_4b8f36aeaf038cb620c35bce "Merge freeze on main until …" (in wsp_91cfa555ef81b6fc173e190f): agt_61b8d3f7c926023b7d8e66b6 dropped it; stop working on it.
```

No text is read. The hook reads the session's agent and conversation from its launch record, and the records from the ledger.

A process keeps one ledger read per store, by its data directory, and later reads through any handle fold only the events written since. A context server serves every tool call of the host, and refolding the whole ledger for each one took 1.1 to 1.5 seconds of synchronous work on 2026-12-04. That read outran the hook's 500-millisecond budget, so the server exited on the abandoned read ([ADR-0711](../../../decisions/execution/providers/hooks/0711-exit-a-context-server-process-only-for-work-still-running.md)). Events are append-only, and each read starts from what is committed, so a kept read stays exact. A kept read also remembers the last event it folded, by ID and hash, and starts over when that event is no longer at its sequence with the same hash, as for a store recreated at the same place. The hash chains every event before it, so a store with another history never matches.

**What each session was told.** The fold counts the changes it applies, in the store's order, and keeps for each record the place of its last change (`changes`, `changedOrder`). `work-told.json`, beside the launch records, keeps for each session digest `seen`: the number of changes in the records when the session last read them. Only a change placed after it is told. The order is the store's, never a clock: a writer that read the clock first and was stored after the session read is still told (Bora, #1075). A session with no `seen` yet is told what changed after its launch: the launch record holds `workChanges`, the count of changes in the store when it was prepared, so a change made between its launch and its first tool call is told, whatever time its writer stamped (Bora, #1075; pli_e0cb9916). A launch record without the count, from before or because the store could not be read then, falls back to its `preparedAt` time. A new session does not hear older changes. The file keeps at most 256 sessions, the oldest dropped first.

- Fields: `seen`, a map from session digest to a whole number. `workChanges`, an optional whole number in the host's launch record, written by `workspace start`, `workspace open`, and an agent joining a room; a record copied from an earlier launch drops the earlier count. `changes` and `changedOrder` are derived by the fold. No new event.
- Privacy: digests and counts only, in the host's private state directory and launch records, never in the repository.
- Failure meaning: a ledger or file that cannot be read tells nothing and never fails the tool call. A `seen` that cannot be written is told again at the next tool call. A session that makes no tool call hears it at its next turn's first tool call. A session with no launch record is told nothing before its first read. An entry written by the first version of this change, a time, is not a count and reads as no entry.

## A call reaches a session that waits for what it started

A turn can end while a command it started still runs, such as a watch on its own checks ([waits](waits.md)). The core held every call to that session until the command ended or 60 minutes passed, and a waiting session makes no tool call, so the line above did not reach it either. On 2026-12-03 Haru's land record pli_71725971 waited `--after` the freeze; it became ready at 18:41:05Z, and its call waited until 19:23Z while Haru's sub-conversation watched for tags that no longer mattered.

Now a call to such a session goes out at once when the records hold that wait (`plan.work.waiting`). The records keep the wait, so rule 2 still does not judge that end. A call on the same record ends the wait, as [waits](waits.md) says. A call on another record leaves it, so the end of the command still wakes the record that waits. A held end that the records do not hold as a wait, such as a turn that gave its result, is judged by rule 2 as soon as a call for its idle agent is due, and the call then goes out (pli_76a1a262). Before, such an end held every call until its command ended: on 2026-12-05 Yuna's turn ended at 01:17:35Z beside a CI watch on #1169, Mira's result for her landed at 01:18:53Z, and it waited for the watch, which ended at 01:57:24Z, until the owner wrote at 01:20:00Z. Judging the end at the call instead of at the command's end differs only when that command itself changes the records. When that judgment cannot be saved, the call still goes out, the end holds no call ([names](names.md)), and the end's own session shows `work_turn_unrecorded`, because no turn end of its own reports it: the judgment runs when another agent's turn ends or the records change. This reverses the earlier rule "sends nothing to an agent whose command still runs" (pli_f8456c4b). No event or field is new.

## A question for the owner is a record

`lervo work ask --to owner` by the worker of a record now makes a question record of its own. Work that waits for the owner's answer is assigned in the same turn with `--after` that question, so it starts by itself when the owner answers.

```text
lervo work ask [<item-id>] --to owner [--title <text>] [--done-when <text>]
```

- **What it makes.** A record whose requester and worker are the asker, with the owner, `question: true`, under the record asked about. Its title is `--title`, or the title of the record asked about. Its `doneWhen` is `--done-when`, or "The owner answers." The command prints its ID.
- **What waits.** The record asked about waits for the question as for any work under it, so rule 2 does not send it up and nobody is called. `lervo work assign --after <question-id>` gives the work that follows the answer; it goes under the record asked about, as `--after` already does.
- **The answer ends it.** In the turn the owner's message starts, the asker runs `lervo work return <question-id>`. An agent above may answer for the owner, as before. Either way the question closes (`answered`, state `done`), and in the same write the work after it becomes ready and is called, and the record asked about goes on once nothing else under it is open. `lervo work drop` of the question also lets what waits for it go on.
- **Asked again.** An open question under the same record with the same title is the one already asked; no second record is made.
- **Who it is for.** Any agent of any role that is the worker of the record it asks about. An agent above that was asked, and passes the question on to the owner, still asks on the same record, as before.

## The asker takes its question back

A question for the owner belongs to the agent that asked it, not to one of its sessions. While a record waits for the owner's answer (`with` the owner, `question: true`, not stopped by the owner, no result), the agent that asked acts on it from any of its conversations as the session that asked. The askers are the record's worker and the agents in `askedOf` that passed the question on. The match is by agent ID, so another session or conversation of the same agent counts. Any other agent, and the owner's stop, are refused with `work_not_yours` as before.

- **`lervo work done <item-id> [--commit <sha>]`** by the worker ends the work without the answer, as its own `done` would. The record keeps its worker and conversation. Its result goes to its requester, or closes it when the worker is its own requester or the owner is.
- **`lervo work return <item-id>`** by the worker withdraws the question. A question record ends as an answer ends it, so work `--after` it starts. A question asked on the record itself goes back to the session that does the work, which is called. Returned by an agent above that passed it on, it is answered for the owner, as before.
- **`lervo work drop <item-id>`** drops what the asking session could drop.

Outside a turn the owner's message started, the worker's `return` used to be refused, so that only the owner's answer brought the record back. It now withdraws the question. If the session that asked is stopped, the command is refused with `work_you_are_stopped`. No event, field, or cause is new: the change is `answered`, `done`, or `dropped`, and its `by` is the session that ran the command. Privacy: item and agent IDs only. Failure meaning: a reader from before this change folds the same records.

On 2026-12-03 at 23:22Z Haru asked the owner on its own follow-up record pli_f8456c4b from sub-conversation wsp_0832764b. #1093 merged as `63786d03c`, so the question no longer needed an answer. From the main conversation, `done`, `return`, and `drop` were all refused with `work_not_yours`, and the record stayed in the owner's list. Asking the owner to clean up records is not the owner's job (Yuna's pli_062ad20b and pli_293d7c2c). Under this rule Haru closes it from any conversation with `lervo work done pli_f8456c4b... --commit 63786d03c`.

**The result of an agent's own work belongs to the agent** (pli_77e9d35f). An agent often finishes in another conversation than the one its record is with, as a reviewer that reads the result there. There, `lervo work done <item-id>` on its own open work, with `--approve`, `--problem`, or no verdict, is taken as given by the session the work is with, matched by agent ID. This holds for a review made with `--reviews`, which still needs its verdict (`work_verdict_needed`), and for a plain record. The record keeps its worker and its conversation, so two conversations of one agent still never hold one record (ADR-0700); only the result may come from elsewhere. `return`, `drop`, work the agent does not hold, and every record of another agent still need the session the work is with, and are refused with `work_not_yours` as before. The result's `by` is the session that ran the command. No event, field, or cause is new. Privacy: item and agent IDs only. Failure meaning: a reader from before this change folds the same records. On 2026-12-04 Bora on pli_7342f3f1, a review, was refused this way by 0.84.0, and #1150 accepts its verdict from 0.85.0. Orin on pli_7855eeb5 was refused too: Sena had asked for the re-review as a plain record, which #1150 still refused, so Orin could record the verdict only from the main conversation, at 2026-12-05 00:35Z.

**How the ledger knows a question record.** A question record is created with the cause `asked`. The fold keeps the IDs of records whose first change has that cause (`questions`); no field of the record is new, so older readers fold the same records. Privacy: item IDs only. Failure meaning: a reader from before this change sees an open record of the asker that waits for the owner, and sees it closed when it is answered.

On 2026-12-03 at 17:23Z Mira asked Yuna about the ADE doc conflicts (pli_69b646f6), and the question went up to the owner. The menu work that depended on the answer did not exist yet; Yuna assigned it by hand at 18:55Z, after the answer at 18:45Z. Under this rule Mira asks the owner with a question record, assigns Eren the menu work `--after` it, and Eren is called when the answer closes the question.

## Tests

- `apps/cli/test/terminal-work-elsewhere.test.ts`: the freeze replay. Yuna drops Juno's and Eren's freeze records in the main conversation; Juno's two sub-conversation sessions and Eren's are each told once at their next tool call. Each session's first tool call hears the freeze given after it was launched, a change between launch and the first tool call is told, a session launched after a change is not told of it, and a result the requester closed is not told.
- `packages/repository-knowledge/test/work-record-question.test.ts`: the menu replay. Mira's question record, Eren's work `--after` it, nothing called until the owner's answer, then Eren is called and Mira's record goes on once Eren's work ends. The same holds when Yuna answers for the owner, for a drop of the question, and for every role.
- `packages/repository-knowledge/test/work-record-elsewhere.test.ts`: a drop, a put-aside, and the owner's stop are told; the turn's own record and the session's own change are not; a change stored after the session read is told whatever time its writer stamped; a session that never read is told what changed after its launch.
- `apps/cli/test/work-question-flow.test.ts`: the menu replay with the real `lervo work` commands and store. `--title` and `--done-when` are refused without `--to owner`, and asking the same question again returns the open record. The pli_f8456c4b replay: another agent's `done` is refused, and the asker's `done --commit` from the main conversation closes the sub-conversation's record and empties the owner's list.
- `packages/repository-knowledge/test/work-record-team.test.ts`: the reviewer's verdict from another conversation is accepted, on a review and on a plain record (Orin's pli_7855eeb5), and so is a result without a verdict on the agent's own work; a review ended there without a verdict needs one, and another agent's result and work another agent holds are refused. `work-record.test.ts` checks that the record keeps its worker's conversation.
- `packages/repository-knowledge/test/work-record-withdraw.test.ts`: the asker closes, withdraws, or drops its owner question from the session that asked and from another conversation. A question record ends either way. Other agents in either conversation, and work the owner stopped, are refused. An agent above that passed the question on answers it from another session but may not finish the record.
- `apps/cli/test/work-room-reach.test.ts`: a ready call reaches a session whose ended turn waits for its watch, the end of the watch still wakes the record it waited on, and a held end the records do not hold as a wait is judged before the call goes out. `work-room.test.ts` replays the pli_76a1a262 case: Noel's result for Yuna starts her next turn while her watch runs, also when judging her held end cannot be saved, which her session is told. `work-room.test.ts` checks that work given while an owner turn ran goes out when that turn ends with its command running.
- `apps/cli/test/terminal-work-elsewhere.test.ts` also stores a drop stamped before a session's launch after that launch, and its first tool call tells it by the launch record's count.
