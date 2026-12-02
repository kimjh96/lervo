# Commitment waits

Status: `proposed`
As of: 2026-12-02

This page holds the detailed rules of [ADR-0696](../../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md), as [ADR-0699](../../../decisions/coordination/conversations/agent-organization/0699-wake-agents-from-lervo-not-from-github.md) amends it, for when a commitment's wait ends and how a commitment wakes its holder. The ADRs state the decision; this page states the rules the gate and the wake apply.

## When a wait ends

A wait records when it began (`since`). A commitment waits only for a teammate's answer, `room_answered`.

- **It ends** once any message of the awaited agent reached the holder strictly after `since`: an answer, progress, or the notice that its turn was cut off. Looking again costs the holder one turn; a wait that never ends is the stall.
- **It is read from the room's own records:** who mentioned or answered whom (`room.mention.recorded`), joined by `mentionId` to when that delivery reached the session (`room.mention.delivered`). Each check reads the newest 1,000 of each kind, the event store's bound. The answer is also the holder's next turn, whose `Stop` meets the commitment.
- **Not counted:** work sent with `lervo workspace send`, which leaves no mention record.
- A wait captured from a turn begins when that turn started, so an answer that arrived during the turn ends it, while the answer that started the turn does not.

## A wait Lervo no longer watches

CLI 0.80.0 could store a wait on `ci_completed`, `review_commented`, `pr_merged`, `pr_closed`, or `tag_published`. Lervo does not watch GitHub to wake an agent any more, and takes no new wait on these: each is refused with `agent_memory_wait_retired`. A stored one is never lost:

- It keeps no one waiting. The `Stop` gate refuses the turn and names it as `waited on <event> <anchor>, no longer watched`. Session start shows the same words.
- Its holder is woken once per item version, whoever recorded it and however old it is ([which commitments wake](#a-commitment-captured-after-its-turn)).
- The holder ends it with `done`, a wait for a teammate's answer, or `hand`.

## A hand-off that was not finished

When one commitment is held by two agents with no giver's `decision` linking them, because `hand`'s second write failed, the receiver's wait is unchecked with the reason `handoff_incomplete`, never ended by the giver's comments. Two agents hold one commitment when their commitments share the subject and an identical `waitsOn`, `since` included, which `hand` copies; the same subject alone can be two agents' separate work.

## A wait that could not be checked

A wait that could not be checked keeps the commitment waiting, so the gate does not refuse a turn on it. It is not a silent pass: every `Stop` the gate allows names it with its reason, and session start names it until a later check finds its outcome.

Session start labels each open commitment's wait the same way: the wait function's outcome, from the same records, as happened, waiting, or unchecked with its reason. It reads them only at session start and only when the agent has a waiting commitment. When any memory item in the store does not read, every label is unchecked with `store_unreadable`, as at the gate, because the item could be the other holder of a commitment that was handed over.

## A commitment captured after its turn

ADR-0693 capture reads a turn in the knowledge resident after the turn's `Stop` has passed, so a commitment it finds reached no gate. When it waits on nothing, nothing else starts its holder's next turn either. The core-link resident starts that turn.

- **Which commitments wake.** An open commitment wakes its holder when Lervo captured it from a turn (`source.origin: turn_capture`), its `waitsOn` is null, and its version was recorded within the last 24 hours. One whose wait Lervo no longer watches wakes its holder whoever recorded it and however old it is. A commitment the agent recorded itself was otherwise in front of its own gate, and one that waits on an answer is the room router's, so neither is woken twice. An older captured version is left to the holder's next `Stop` and session start, so a release that brings the wake does not wake every holder of old entries at once.
- **Done work first.** Before waking anyone, the look closes each commitment whose `closesOn` already holds, such as a merge that landed, as a result, the way the gate does. A close the anchor check could not verify closes nothing, and the holder is woken.
- **Once per item version.** A wake is keyed by the item and its version's content hash. A later version of the same item, such as one capture records again, may wake its holder again; the same version never does. The look reads the newest 1,000 `agent.commitment.woken` records. When that read is full and its oldest record is still inside the 24 hours, a record of a version that still wakes may lie beyond it, so the look counts the records as unreadable and wakes no one.
- **A holder whose turn runs.** A holder with a turn running, as the room link saw its sessions, is not woken. That turn's `Stop` meets the commitment, and its end makes the resident look again.
- **The gate's bound holds.** Once a turn's gate ends `unfinished` naming an item, the wake stays off for that item at every version until a later version leaves the actionable state: done, waited, handed, withdrawn, or no longer a commitment. So the look after a running turn that ended `unfinished` wakes no one, and a woken turn whose reply only restates the work, captured again as a new version, does not wake its holder again. The look reads the newest 1,000 `agent.commitment.unfinished` records next to the `woken` ones, with the same rule for a full read. It also reads the `unfinished` events that still wait in the gate's marker, `pending-events.json`, before it reads the store, so an event moving from one to the other is never missed. A marker that does not read counts as unreadable records, and the look wakes no one.
- **When it looks.** The resident removes CLI 0.80.0's `delivery-failed-event_resume.json`, whose commitments wake here now, and looks at every registered repository when it starts, and at a repository whenever a turn ends there. A turn's end queues its capture, so the resident watches that repository's capture queue (`.lervo/state/knowledge/agent-memory/queue/`) and looks again a second after it changes, which is when capture settles a turn. It stops watching once the queue is empty, as read before the look reads the store: capture writes its version before it removes the turn, so a capture that finishes during a look keeps the repository looked at. A queue it cannot watch is looked at each minute while it holds turns, and the failure is logged.
- **Delivery.** The wake goes to the holder's session in the commitment's conversation that works now or worked last, else to its newest session anywhere. The line names the commitment by subject and item ID and the four ways the woken turn can end: `done`, `wait`, `hand`, or `withdraw`. A delivery no session can take is tried again under the same `deliveryId`, after 1, 2, 4, and 8 minutes, then every 15, each failure logged. Past 8 attempts it is never dropped: the resident keeps the private record `.lervo/state/knowledge/agent-memory/gate/delivery-failed-captured_wake.json`, which raises the owner's `commitment_delivery_failed` attention item, and keeps trying every 15 minutes. The delivery that succeeds removes the item.
- **Deliver, then record.** `agent.commitment.woken` is recorded after the delivery, straight to the event store. A lost wake is the stall the wake prevents; a repeated one is one turn on an open commitment, which the gate makes harmless. A record the store cannot take is written again at each look, and this resident never delivers that version again; a resident that starts before the record is written delivers it at most once more. Meanwhile the resident keeps the private record `.lervo/state/knowledge/agent-memory/gate/wake-misses.json`, which raises the owner's `commitment_wake_unrecorded` attention item, logs the miss, and looks again after 1, 2, 4, and 8 minutes, then every 15. The first look with every record written removes the record. A store or wake records that cannot be read wake no one. A record whose attention file cannot be written either is logged with that fact.
- **Known gap.** The record comes before the delivery, so a resident that stops between the two leaves a recorded wake undelivered. The commitment stays actionable, and the holder's next `Stop` refuses it.

## Withdrawing a commitment captured by mistake

Capture can find a commitment in a turn that took on no such work, such as an answer that said "I'll look" about something it then did. ADR-0693 had no way to withdraw an entry: a `decision` over an open commitment is refused with `agent_memory_commitment_open`. `lervo agent commitment withdraw <item>` is the close path. It applies only to the caller's own open commitment whose current version Lervo captured from a turn, and writes a `decision` on the same subject whose text is exactly `Withdrawn: not a commitment.`, keeping the commitment's anchors and `closesOn` among its anchors. The item is then no longer a commitment, so the gate does not count it and no later look wakes it. A commitment the agent recorded itself, including one it gave a wait or received in a hand-off, is refused with `agent_memory_withdrawal_refused`; it ends by `done`, `wait`, or `hand`. The store refuses a withdrawal in any other form with the same code.

## Verification

A wait for a teammate survives another teammate's message and one delivered before it began, and ends when the awaited one's message was delivered after. A commitment two agents hold after an unfinished hand-off is unchecked with `handoff_incomplete`, named at every turn end the gate allows. A stored `pr_merged` wait a month old wakes its holder once across two residents, and its turn is refused with the wait named as no longer watched until the holder settles it.

A commitment captured after its turn's `Stop`, with no wait, wakes its holder with one `agent.commitment.woken` record and one delivery; a second look, and a resident that started again, wake no one for that version, and a captured commitment waiting on an answer wakes no one. The woken turn's gate refuses it, and `withdraw` lets that turn end. A holder whose turn runs is not woken, and an item a turn's gate ended `unfinished` wakes no one at any version until it leaves the actionable state. A wake whose record cannot be written is delivered once, raises `commitment_wake_unrecorded`, and is recorded when the store takes it; a resident that starts again before that delivers it at most once more. A wake no session takes raises `commitment_delivery_failed` after 8 attempts, is still delivered once a session takes it, and the item goes; event resume does the same for a resume. `withdraw` refuses a commitment the agent recorded itself and another agent's.

A repeated hand-off: after the giver's write fails, running `hand` again leaves the receiver's commitment unchanged and writes the giver's `decision` with the receiver's first `recordedAt`. A hand-off to an agent holding a different commitment on the same subject is refused with `commitment_subject_taken`, and neither agent's entry changes.
