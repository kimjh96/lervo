# Plan ledger contract

This specification holds the item states, events, failure codes and privacy rules of [ADR-0563](../../decisions/foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md). The plan ledger keeps the plan of a piece of work as a tree that Lervo owns, so the plan survives compaction, a new session and a change of host.

## Slices

| Slice | Scope                                                                                                                                                        | State   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| S1    | The ledger: item tree, evidence-only close, schema 9 events, `lervo plan`, and the open items in every turn's context.                                       | landed  |
| S2    | Capture: the owner-turn assessment of ADR-0467 also returns the work an exchange leaves open, and the resident writes it to the ledger.                      | landed  |
| S2b   | Close: the same assessment also reports shown items the exchange finished or replaced, and the resident closes them only with evidence it observes.          | landed  |
| S3    | Stop check: the Stop hook blocks a turn that leaves an owner clause, a related item, a stated finding or a delivered health line without action or deferral. | planned |
| S4    | Compaction comparison, missed-item escalation, drift lines, the workstream as a ledger view, and one ledger on every host through the Hub.                   | planned |

## Capture (S2)

The owner-turn assessment that already reads each owner turn and the preceding agent turn (ADR-0467) also returns `planItems`. One call does both, so capture adds no provider call.

- **What counts.**
  - A `directive` is work the owner asks for, including a task-scoped request that rule capture calls `none`.
  - A `plan` is a next step the agent committed to.
  - A `finding` is a defect or gap the agent stated as not fixed yet or deferred.
  - Questions, status requests, acknowledgements and finished work are not items.
  - A step that only carries out an item, such as waiting for checks, merging after they pass, or telling a coordinating session, belongs to that item.
- **What the assessment sees.**
  - At most 32 open items: in-progress first, then the most recently changed.
  - Each item appears as a short reference `p1` to `p32`, never as a ledger id (ADR-0604, ADR-0608).
  - It omits work these items already cover, and cites a parent by reference.
- **Once per turn.** Items are written from the attempt that settles the turn. A regenerated, retried or deferred attempt writes none, so repeated attempts never add paraphrases of the same work.
- **Confidence.** `high` confidence is `open`. Anything less certain is a `candidate`, which S3 confirms with an independent cross-check. At most 64 candidates stay open, and candidates never reach a turn's context.
- **Same work.**
  - An open item with the same parent and normalized title, from any source or of any kind, is the same work, and nothing new is written.
  - An explicit restatement confirms a candidate as `open`.
- **Privacy.**
  - A title the practice sanitizer would change, because it holds a secret, a credential or a home path, is dropped.
  - Plan context and plan items count outside the owner-rule capture budget, as practice does.
- **Isolation.**
  - The wire schema states only the shape. The parser drops an out-of-bounds item alone and keeps at most eight.
  - A value that is not a list records `planItemsFailure: invalid` and never fails rule capture.
  - Before schema 9 is active, nothing is written.

## Close (S2b)

By 2026-11-23 the Lervo ledger held 59 open items, many of them finished: merges and releases from earlier sessions. Nothing closed an item except `lervo plan close`, so every turn's plan lines showed stale work, and a Stop check over them would block every turn. The owner-turn assessment therefore also returns `closedPlanItems`, in the same call.

- **What it reports.** A shown item the exchange finished (`done`) or replaced with another shown item (`superseded`), by its `p<n>` reference.
- **Evidence by name.** A `done` close names the release tag that finished the work, never a pull request ([ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). The assessment never writes a commit hash (ADR-0608).
- **Grounded in the exchange.** A close is permanent, so the evidence must appear in the owner turn or the preceding agent turn itself, as its exact tag. A tag the provider supplies on its own never closes an item.
- **Lervo verifies.**
  - A release must be a tag of this repository.
  - Evidence may predate its item by at most a day, the time a named turn can wait in the queue. Older evidence belongs to other work.
- **Supersede.** The replacement must be another shown item that stays open after the response, so two items never replace each other and the work never disappears.
  - Anything Lervo cannot observe leaves the item open. A statement in the conversation never closes an item.
- **Bounds.** At most eight closes per turn, one per reference, and one item per tag. A malformed close, or one naming a pull request, is dropped alone. A value that is not a list marks the parsed assessment `closedPlanItemsFailure: invalid`, closes nothing, and never fails rule capture.
- **Once per turn.** Closes come from the settling attempt only, like captured items.

## Items and states

An item records `itemId`, `parentId`, `kind`, `title`, `state`, `source`, and, once closed, `reason`, `evidence` and `supersededBy`.

- **Kinds:**
  - `objective`: a goal that holds other items.
  - `directive`: an owner instruction.
  - `plan`: a step the agent committed to.
  - `finding`: a defect or gap marked for later repair.
- **Open states:**
  - `candidate`: captured but not yet confirmed.
  - `open`
  - `in_progress`
- **Closed states:**
  - `done`: needs evidence.
  - `cancelled`: the owner withdrew the item.
  - `superseded`: names the item that replaces it.

  A closed item never changes again.

- **Parents:** a missing parent places the item at the root. A parent cycle is broken at the earlier item.
- **Identity:** the id derives from the source, parent, kind and normalized title. Capturing an open item again returns it. Work that closed and comes back is a new item: the id chains from the closed one.
- **Moves:** a move under the item itself or one of its descendants is refused (`plan_item_invalid`).

## Evidence

An item closes as `done` only with evidence Lervo observes when the item closes. Lervo records the evidence exactly:

- `commit`: the commit exists and is reachable from the named branch, or from `HEAD` when no branch is named. It is stored as its full id, so a short id cannot become ambiguous later. A branch name must be a plain ref name.
- `release`: a tag of this repository.
- `event`: an event in this repository's event store, such as a check or deployment record. A plan ledger event is never evidence, so an item cannot prove itself.

A statement in the conversation is never evidence.

## Events

All events are schema 9. They wait for the writer activation of [event envelope compatibility](../execution/events-and-privacy/event-envelope-compatibility.md).

| Event                | Fields                                                                 | Meaning                                                 |
| -------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `plan.item.captured` | `itemId`, `parentId`, `kind`, `title`, `state`, `source`, `occurredAt` | A new item. A replay of an existing id changes nothing. |
| `plan.item.updated`  | `itemId`, `parentId`, `title`, `state`, `occurredAt`                   | An open item was retitled, moved or changed open state. |
| `plan.item.closed`   | `itemId`, `state`, `reason`, `evidence`, `supersededBy`, `occurredAt`  | The item closed. Later events never reopen it.          |
| `plan.summary.gap`   | `summaryDigest`, `itemIds`, `occurredAt`                               | S4: open items a compaction summary omitted.            |
| `plan.turn.blocked`  | `turnId`, `itemIds`, `attempt`, `occurredAt`                           | S3: the Stop hook sent a turn back, at most twice.      |
| `plan.item.missed`   | `itemId`, `cause` (`owner_asked`, `owner_corrected`), `occurredAt`     | S4: the owner had to raise an item Lervo already held.  |

ADR-0563 named five events. `plan.item.updated` was added so that a candidate can be confirmed and an item can be started or moved without being closed.

`source` records:

- `origin`: `transcript`, `agent_command` or `workstream`;
- `provider`;
- `sessionDigest`: the sha256 of the provider session id;
- `transcriptOffset`.

## Privacy

- A title or reason is one line of at most 240 characters, a short paraphrase.
- No event carries prompt text, a transcript excerpt, a document body or a raw session id.
- Evidence refs are commit ids, tags or event ids, never paths or free text.

## Failure codes

| Code                            | Meaning                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `plan_ledger_inactive`          | The writer has not selected schema 9; nothing was written.                            |
| `plan_item_invalid`             | A title, reason or superseding item is missing or out of bounds.                      |
| `plan_item_unknown`             | The item or parent does not exist.                                                    |
| `plan_item_closed`              | The item is already closed.                                                           |
| `plan_item_evidence_required`   | `done` was requested without evidence.                                                |
| `plan_item_evidence_unverified` | Lervo could not observe the commit, tag or event, or the commit is not on the branch. |

## Delivery

A turn is not shown plan items. It is shown the agent's own [work records](work-records/commands.md#what-a-turn-is-shown) ([ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). `lervo plan list` shows every open item.

## Known limits of S1

- **Ledger read cost.** A process keeps one plan ledger read per store, by its data directory, and a later read through any handle folds only the plan events written since (`plan-ledger-read.ts`). It remembers the last event it folded by ID and hash, and starts over when that event is no longer at its sequence with the same hash, as for a store recreated at the same place. It keeps the fold with parents unchecked, so a parent captured after its child is still found. The ledger it hands out is a frozen copy with parents checked, made again only when a plan event arrived. Before, every read folded every plan event. The memory a tool hook delivers checks its plan anchors against this ledger, so each served tool hook folded about 8,900 plan events. On 2026-12-18, 160 real tool calls replayed through the served hook path (host load about 30, CPU profiler on) took a p50 of 1,603 ms, a p95 of 7,972 ms, and a mean of 2,449 ms. That read was 231 of the 410 sampled seconds. After the change, the same calls took a p50 of 1,321 ms, a p95 of 2,578 ms, and a mean of 1,418 ms, and the memory delivery took 4.8 sampled seconds in all. A process that has read nothing yet still folds every plan event once. Such processes include a hook the busy context server declines, which runs in its own process, and a one-shot command.
- **Rollback after activation.** A repository whose writer selected schema 9 cannot be opened by a CLI older than this release. A host rollback across the activation therefore needs the writer rolled back first (`lervo event-contract rollback`). This was already true when schema 8 was activated.
