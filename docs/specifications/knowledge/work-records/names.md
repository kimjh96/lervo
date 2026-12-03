# Names in a turn's last words

Status: `planned`
As of: 2026-12-04

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). It says which `@Name` mentions of a turn a work record backs, and what happens to the rest.

## Which names are backed

When a turn ends, the core reads the `@Name` mentions of team agents in the turn's last words, outside code. A name is backed only when a work change the sender made in that turn reached the named agent (the owner's rule, pli_c7b7cdee and pli_98605844). That change is a record the sender assigned to that agent, asked of it, returned or handed to it, or a record whose result the sender gave to it. A change reaches the agent whose move the open record is after the change, when the change called that agent or left a result for it, as the table of who is called in ADR-0700 says. The record must still be open and with that agent when the turn ends. So work handed out and then dropped, closed, or handed on in the same turn calls nobody the turn names.

A record that only links the two backs nothing. Being its requester, worker, or someone asked on it or who handed it on is not enough. On 2026-12-03 at 13:31Z Noel wrote "`@Bora`: re-review. `@Yuna`: decide after Bora passes." The turn handed Bora a review and gave Yuna nothing. Yuna was only the requester above Noel's work. Since #1003 the core had counted any open record that linked the sender and the named agent, so `@Yuna` showed as backed. Under this rule `@Bora` is backed with the review, and `@Yuna` is unbacked.

Three of Bora's #1003 cases still hold. A turn whose end accepts a result, a drop, and a lead's `done` that closes the results under it all call nobody they name, so those names are unbacked. The sender itself is never named, and Lervo's agents are not on the team.

Names are judged on the records as the turn's own end leaves them, in the same write as that end.

## What the ledger keeps for this

For each agent's conversation, the ledger keeps what its own changes reached since its last turn ended (`reached`). Each entry holds the agent, the record, and when the change was written, newest last. A `plan.work.changed` event adds one when its `by` is that conversation and the change reached an agent other than the sender's own. A `plan.work.unbacked` event of that conversation empties it, because it ends that conversation's turn. A turn end writes that event whenever the conversation has names to keep, names to clear, or agents it reached. A turn that reached nobody and named nobody writes nothing. `reached` holds agent and item IDs and times only. It keeps at most 32 entries, dropping the oldest, which can only leave a name unbacked. It is dropped in the same write that removes the conversation or retires the agent.

A name is backed by the newest entry for that agent that is not older than the turn's start and whose record still reaches the agent. So when a turn gave Orin two records and dropped the second, the first still backs `@Orin`. The start filter covers what no turn end cleared. History from before this rule never wrote the clearing event, and a turn cut off by an app restart ends without one. Without the filter, those old changes would back a name once in the next turn (Bora, #1023). The start is the time the room saw the turn begin. A turn ended in a process that did not see it start has no start, so all of its conversation's entries count.

## An end that waits for its command

A turn can end while a command or subagent it started still runs, such as a CI watcher. Its end is not judged then: the turn has not stopped, so rule 2 waits until nothing it started runs. Its last words still go out at once with whatever its changes called. So the room holds the end first, and then saves its names right away and sends the `work_mentions` line. The names are judged on the records as the end would leave them if it were judged now, so an agent the end itself will call is backed. Such an end usually waits for what it started ([waits](waits.md)) and calls nobody. One that does not wait, because its record has had three waits, goes one step up after a second turn that brought nothing, and so backs the requester above. Only the name events of that judgment are written. Holding the end before saving its names means a names write that fails loses no end.

The end itself is judged later, when what it started has finished, and its names are not judged again from the words. Its write clears what its own move reached, and what changes made while it waited reached, such as a result its watcher gave, so a later turn cannot count them. An agent reached that way leaves the names kept as calling nobody, because it was called after all, and the next turn is not told that the name called nobody. A kept name that is backed now goes into `plan.work.backed` with the record of the newest change that reached it, and the core sends the `work_mentions` line again (pli_9b55c606). The new line carries the names the first line backed and the new ones. The ADE takes the newest line that follows a message, so the pill of that name turns from the failed color to a backed one. Nothing else sends a second line. An end whose names could not be saved when it arrived sent no line, so none is corrected, and no name is backed then: the names its conversation keeps are an earlier turn's (Bora, #1038). If a turn has started by then, the end may never be judged on its own, because the next end of that conversation speaks for it, and the first line stands.

Before this (pli_5258517c), the names waited with the end. On 2026-12-03 Noel ended the 13:31Z turn with a CI watcher running. When the watcher finished at 13:53:45Z, its notice had already started Noel's next turn, so the held end was not judged. That next turn also ended with a watcher running, and its end replaced the held one. The 13:31Z names were never judged, no `work_mentions` line went out, and the ADE drew `@Yuna` as a plain pill. A turn's names that are not judged look like a backed name, so this hid the wrong backing rule as well.

## A name that calls nobody

The product owner decided on 2026-12-02 that a name without an assignment asks nothing and adds no line to the room. The unbacked names are written in `plan.work.unbacked` in the same write as the turn's end, at most 16. The sender's next turn says "`@Name` called nobody", by the name the team has now, or by the ID when the team cannot be read. Every later turn end of the sender writes the event again, so what it kept is replaced. When that turn named nobody, an empty `named` clears it, so the notice is shown with one turn only. A turn that was cut off and is ended when the app comes back clears nothing: it may never have shown the notice, so the turn started again shows it. A sender that still has work goes on by rule 2; nobody else is called.

## A name that shows a hand-over

The owner's rule_5a63f674 says the conversation adds no line for each hand-over; the agents' own `@Name` mentions show them. The room tells each agent to name the agent it assigns, asks, or returns work to with `@Name` in that turn's last message. In the same write as the turn's end, the backed names go into `plan.work.backed`, in the order the words first named them, at most 16. Each carries the record of the newest change of the turn that reached that agent. No event is written when no name is backed.

Once the end is saved, the core sends the sender's conversation the line `work_mentions` through `core.notices` ([turns the core starts](../../execution/product-surfaces/ade-core-link/turns-the-core-starts.md)). It shows nothing. Its parameters are `mention0` to `mention15`, each `<agent ID> <item ID>` of one backed name. It goes only when the last words named another team agent, so a line with no parameters says that every such name is unbacked. It follows the turn's last agent message in that session's conversation, and it ends no turn there.

The ADE keeps a backed name as today's pill, and pressing it opens the work it went with. `work.read` takes `workspaceId`, `itemId`, `fromAgentId`, `toAgentId`, and `at`, the time of the `work_mentions` line, and reads only. It answers `work: null` when the arguments, the conversation, or the record cannot be found. Otherwise it answers the record's `title`, its `doneWhen` for new work and a review, `kind`, what the sender's change was, with its `commit`, and `status`, how the record stands now for the named agent, with `statusAgentId` and `statusCommit`. The change is the newest `plan.work.changed` of that record by the sender at or before `at`, read newest first, at most 20,000 events. One that is not found reads as `other`, never a guess. It holds IDs, the title, and the finishing condition, never message text. It draws an unbacked one as the same pill in the failed color, which says when opened that the name was not sent and why ([ADE rooms](../../execution/product-surfaces/ade-rooms.md), "The ADE"). A turn that names more than 16 backed agents is cut at 16 in the event and the line. A full line therefore leaves the rest unjudged: the ADE draws a name it leaves out plainly, not in the failed color. The sender's own name and names in code are neither.

## Failure meaning

A turn end whose names could not be saved is not saved at all, so it is tried again. Its `reached` stays until a saved end clears it, so the retry judges the same changes. When the records cannot be read, the turn says no name is unbacked, because it read nothing (rule_71ba2fb3). Such a turn sends no `work_mentions`, so the ADE draws its names as plain mentions, neither linked nor warned.

## Tests

- Today's case: a turn that hands a record to Bora and names `@Bora` and `@Yuna`, where Yuna is only the requester above. `@Bora` is backed with the review; `@Yuna` is unbacked and gets the "called nobody" notice. The test runs on the ledger and on the room's turn end, which feeds the ADE (`work-record-names.test.ts`, `work-room.test.ts`).
- A record that only links the two backs nothing, and a change of an earlier turn backs no name of a later one.
- A question asked of the agent, an answer returned to it, and a result given to it each back its name. A result the sender's `done` closes does not.
- Work dropped in the same turn, a result the turn's end accepts, and a lead's `done` call nobody the turn names.
- `reached` is dropped with its conversation, and keeps at most 32 entries.
- A change written before the turn started backs no name, also one from history that no turn end cleared. When two records reached the same agent and the newer one was dropped, the older one still backs the name.
- A turn that ends while its CI watcher runs has its names judged and its `work_mentions` line sent at once. When the watcher's end starts the next turn and that turn ends with another watcher, the held names are not judged again. An end that will itself call the requester above backs that name, and the held end leaves nothing in `reached`. A held end whose names cannot be saved is still judged when its command ends (`work-room.test.ts`).
