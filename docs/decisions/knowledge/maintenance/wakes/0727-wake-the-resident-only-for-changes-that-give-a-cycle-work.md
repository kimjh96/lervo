# ADR-0727: Wake the resident only for changes that give a cycle work

Status: `accepted`
Decision date: 2026-12-05
Amended by: [ADR-0736](0736-wake-for-the-records-an-owners-messages-wait-for.md) (only the waiting records' changes enter the fence)
Amends: [ADR-0598](../0598-keep-an-owner-resident-from-waking-itself.md) (which events enter the fence), [ADR-0702](../../documents/capture/0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (a record's quiet time is a due time), [native skill observation](../../../../specifications/execution/provider-adapters/native-skill-observation.md) (how the terminal skill queue is drained)
Related: [ADR-0595](../0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md), [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md), [ADR-0660](../../../operations/storage/0660-keep-cas-retention-due-until-the-store-settles.md), [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

On 0.86.0 the host knowledge worker used 46.4% of a core over 30 minutes while the team worked, up from 35.3% on 0.85.0. A `lervo` cycle had become cheaper, a median of 19 CPU seconds against 33 to 42, but 23 `lervo` cycles ran where 8 had run before. Nearly every cycle classified as `waiting`: convergence yielded to the foreground (`knowledge_foreground_yield`) and nothing was assessed, generated or applied.

Each cycle's `terminal.skill.turn_assessed` events share one time, which marks when the cycle ran. Lining those times up against a copy of the event store from the same window shows what started each cycle:

- The fence's event head excludes only the three outcome types of ADR-0598. In those 30 minutes the team appended `execution.stages.observed` (114), `context.selected` (103), `plan.work.changed` (84), `context.quality.prepared` (65), `terminal.turn.observed` (64), `plan.work.called` (57), `resource.usage.recorded` (56) and more. Every one moved the head and woke a full cycle.
- The resident moved the fence itself. Every cycle appended four `terminal.skill.turn_assessed` events (96 in the window), removed four records from the terminal skill queue, and rewrote the practice state. All three are fence inputs: the event head, the queue directory's metadata, and `practice/state.json`'s metadata. Two cycles, at 09:28:31Z and 09:35:42Z, followed no other event at all.
- Each team turn's Stop adds a record to the terminal skill queue, and a cycle drains at most four. The queue never emptied, so every cycle saw a changed directory.
- One convergence delivery waited on the foreground share the whole time. A due delivery forbids a skip, so every wake ran the full cycle, and every wake reset the backoff, so cycles came every 30 to 60 seconds.

None of the 23 cycles carried a convergence retry time, so retries of held items did not start them.

A full cycle reads few of these events for work. An inventory of every event read reachable from a full cycle found:

- context, execution, document-load and resource-usage records are read by no stage that makes work;
- terminal turn, context, session and skill records reach the cycle through the terminal skill and owner-turn capture queues, and practice usage reads them once a day through `practiceDue`;
- mentions, agent and workstream snapshots, application workspaces and plan items are projections or prompt input;
- assignment records, including a refused claim, are read inside a claimed convergence stage, whose work is the knowledge outbox, and as retention roots, which the retention-only slice of ADR-0660 rechecks on its own due time;
- work records give work in one case only. An owner's messages in an open record wait for it (ADR-0702), and a record's change can release them. Only `plan.work.changed` changes a record's state or joins a message to it. The other work-record facts (calls, deliveries, holds, waits and backing) do not.

## Decision

### The event head leaves out events that give a cycle no work

`UNWORKED_EVENT_TYPES` in `resident-authored-events.ts` lists the types above, by exact name. They enter neither the fence's event head nor the wake key, whoever appends them. `plan.work.changed` enters only while an owner's messages wait for their open record. A type that is not listed still wakes the resident, so a new type can only wake it more often, as in ADR-0598.

### A waiting record states when it is released

When the capture stage groups the owner's messages by record, it writes `instruction-capture/exchange-wait.json` with the time the first waiting record's quiet time ends. When nothing waits, it removes the file. The fence reads the file at every observation:

- it lets `plan.work.changed` into the event head while the file exists;
- it adds the release time to `localWakeAt`, so the quiet time's end wakes the resident without any other change.

A file that cannot be read counts as waiting with no release time. Work records then keep waking the resident until the stage rewrites the file.

### Queued terminal turns fall due by time

The terminal skill queue no longer enters the fence by its directory's metadata. The queue is due ten minutes after its oldest record was written, and that time enters `localWakeAt`. A due queue is due work, so no cycle is skipped while it waits.

- A cycle drains the whole queue, up to its 128-record bound. A record left behind would already have been due when the cycle began, so it would wait for the next change instead of the next batch.
- Nothing a turn writes wakes a resting resident any more. So the hook that writes the record starting a batch, into a queue that held no record, asks the resident for a cycle (`requestKnowledgeResidentCycle`, ADR-0606). A record that joins a batch asks nothing. The hook only checks whether another record exists; it still scans no record and cleans nothing.

### A cycle's own due times are read after it

The resident's next wake used the due time that the fence read before the cycle. A cycle can write a due time itself: the capture stage's release time, or a turn queued while it ran. Earlier, the cycle's own writes woke the next cycle and hid this; without that self-wake, the due time was lost. So once the full cycle ends, the resident reads the local due time again (`residentLocalWake`):

- a future one is scheduled;
- one that fell due while the cycle ran gets a cycle at once, because the cycle may have read the work before it was due;
- one already due before the cycle began is work the cycle saw and left, so it waits for a change, as a due delivery does, and never spins.

### The resident's own practice state does not wake it

`practice/state.json`'s metadata leaves the fence. Only the resident's own cycle writes that file. `practiceDue` already reads what in it is due, so practice work still enters the fence by what falls due, as ADR-0595 requires.

## States, events, privacy, and failure meaning

- `instruction-capture/exchange-wait.json` is a new private state file: mode 0600, under the existing 0700 capture directory. It holds `schemaVersion: 1` and `releaseAt`, an ISO time. It carries no message text, record ID or count. Losing it costs at most one capture that waits for another wake.
- No event, event field, or failure code is added.
- Equality of the fence still proves only that its observed inputs did not change, never document currency.

## Consequences

- A team's prompts, tool calls, mentions, lease changes and work-record bookkeeping no longer start full cycles.
- The resident's own skill assessments, queue drains and practice writes no longer start the next cycle.
- Skill usage attribution now lags a turn by up to ten minutes. Nothing reads it sooner.
- A batch costs one request write from the hook that starts it, and one fence observation that is skipped until the batch falls due.
- Replaying the 23 cycle starts of the 0.86.0 window against this fence leaves one start that an event would still cause (a baseline request at 09:43Z), if no owner message waited on an open record. If one did, `plan.work.changed` would still wake 12 of the 23.
- This decision does not change what a foreground yield does. A delivery the share refuses stays due, so the queue's due time, a capture, or the backoff timer still runs a full cycle that cannot do the delivery. That cost must be measured after the release that carries this decision.

## Verification

Each test below fails on origin/main.

- `resident-authored-events.test.ts`: team records, the resident's skill records, and work-record facts other than a change leave the head unchanged. `plan.work.changed` moves it only while a message waits. No listed type is one that gives work the fence sees nowhere else.
- `resident-wake-fence.test.ts`:
  - A queued turn leaves the fingerprint unchanged and falls due ten minutes after it was written.
  - A practice state write that changes nothing due leaves the fingerprint unchanged.
  - A written release time becomes `localWakeAt`, and an unreadable file counts as waiting.
- `instruction-capture-exchange.test.ts`: an open record's waiting messages name their release time; a closed record names none.
- `resident-cycle.test.ts`:
  - a release time the cycle wrote is the next wake, not the next UTC day the fence read before it;
  - a due time that passed during the cycle runs another at once;
  - one due before the cycle began does not.
- `terminal-skill-queue.test.ts`: the record that starts a batch writes the resident request; the next record does not.
- `terminal-skill-cost-scopes.test.ts`: one cycle drains 40 due records; origin/main's drain left 36.
