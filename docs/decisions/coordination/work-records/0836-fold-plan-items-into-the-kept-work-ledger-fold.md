# ADR-0836: Fold plan items into the kept work ledger fold

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0826](0826-keep-the-work-ledger-fold-as-rows-read-by-key.md) (section 1)
Related: [plan ledger](../../../specifications/knowledge/plan-ledger.md), `pli_1361f48c`, `pli_d81b4d30`

## Context

A process kept one plan ledger read per store in memory and folded only the plan events written since its last read. A process that had read nothing yet still folded every plan event. Every one-shot `lervo work` command, wait runner, and hook the context server declines is such a process.

On 2026-12-18 a copy of the owner's store held 8,925 plan events and 5,047 plan items, 1,278 of them open. A cold process took 492 to 1,780 ms to read the plan ledger (host load about 17).

A move read the whole plan ledger under the store's write lock to learn whether its record's item exists (`pli_d81b4d30`). The work ledger it had read under the same lock was kept as rows, but the plan ledger was not.

## Decision

1. The work ledger fold holds the plan items as one more map, `planItems`, keyed by item ID, with one kept index, `open`. A work ledger read folds the plan item events (`plan.item.captured`, `plan.item.updated`, `plan.item.closed`) with the work events, in store order, so the fold beside the store keeps the plan items as rows and a cold process reads only the events written since the kept head.
2. A fold step replaces an item with a new value and never changes one in place, because a value is shared between a ledger already read and the copy a later fold derives from it.
3. `readPlanLedger` reads the work ledger and hands out a view of its plan items. The view copies and freezes an item when it is first looked up. The capture paths read the open items from the kept index, not by filtering every item. `lervo plan list` still reads every item, because it shows the closed ancestors of open items.
4. A parent is decided when an item is read, from the item's own ancestors, so the answer does not depend on which item was read first:
   - an item whose parent is missing is at the root;
   - an item on a parent cycle is at the root only when it is the item of that cycle captured first (by capture time, then item ID); the cycle's other items keep their parents;
   - an item whose chain leads into a cycle, or to a missing item further up, keeps its parent.

   The rule before ("a parent cycle is broken at the earlier item") was decided while folding, in event order. A kept fold read by key has no such order.

5. A move checks its record's item against the plan items of the work ledger it read under the lock. It no longer reads the plan ledger there.
6. A hook reads the plan ledger for an agent's memory with `readPlanLedgerWithin`, in pages that stop at the hook's deadline, as the tool hook already reads the work ledger for a work change. A read that stops gives the memory's plan anchors the state `unknown` for that hook, and the next hook reads on from where it stopped. With no fold beside the store, a synchronous read would hold a hook for the whole fold.

## Rejected alternatives

- **Keep a separate plan ledger fold beside the store.** It would repeat the head, prune, code-identity, and recovery rules of ADR-0826 and ADR-0830 for one more file, and a move would read two heads under the lock. The plan events are in the same store and the work ledger read already passes over them.
- **Keep the parents checked in the fold.** A parent captured after its child, or a closed item that a later capture links to, changes the answer for items already kept. Checking at read time costs a walk up the ancestors of the items read.

## Consequences

- A kept fold made by an earlier code has no plan items. The fold modules include the plan ledger module, so the identity of the fold changes and the first read after an install reads from the start, as ADR-0830 states.
- The kept head counts plan events toward the 500 events after which a read keeps its fold.
- A lookup of an item copies it once per view. A view that iterates every item copies every item, as the whole read did before.

## Verification

- `reads the plan from the fold another process kept, folding only the plan events since` in `plan-ledger-kept.test.ts`: after a kept fold of over 1,000 events, a fresh read lists only the 2 later events and answers what a fold of every event answers.
- `decides each parent from its own ancestors, whichever item is read first` in `plan-ledger.test.ts` covers a tail into a cycle, the cycle, a missing parent, and a child of a root item, read in three orders.
- `stops a hook's plan read at its deadline and reads on from there at the next call` in `plan-ledger-kept.test.ts`: a read whose deadline has passed lists one page and gives nothing; the next read lists only the remaining events and answers what a fold of every event answers.
- `opens a new record's plan item without reading the plan under the write lock (pli_d81b4d30)` in `work-record-store.test.ts`: a process that has read nothing opens two records, one whose plan item exists and one whose does not, and lists no event under the lock.
- `gives the open items from the kept index as a whole read filters them` and `leaves a ledger already read unchanged when later events fold onto a copy` in `plan-ledger.test.ts`.

## Measured results

On 2026-12-19, on the same copy of the owner's store (8,925 plan events and 48,819 work events), with host load about 25. Each figure is a new process that opens the store, reads the plan ledger, and looks up one item:

| Case                                                                     | Runs | Plan ledger read              |
| ------------------------------------------------------------------------ | ---- | ----------------------------- |
| Before, no kept plan fold (2026-12-18, load about 17)                    | 3    | 492 to 1,780 ms               |
| After, kept fold at the store's last event                               | 10   | median 10 ms, slowest 82 ms   |
| After, kept fold 499 folded events behind, the most a read leaves unkept | 10   | median 123 ms, slowest 370 ms |
| After, no kept fold                                                      | 3    | 15.7 to 23.0 s                |

The last row is a read with no fold beside the store, as the first read after an install is. It now folds every work event with the plan events. `lervo upgrade --apply` keeps the CLI's fold, so a command after an upgrade does not pay it. The hook runtime has its own fold, which no upgrade keeps; its hooks read in pages up to their deadline (decision 6), so the first hooks after an install give plan anchors as `unknown` instead of waiting, and later hooks read on. A command that reads the plan ledger with no fold kept for its code is slower than before. Ten runs give no stable 95th percentile, so the slowest run is shown instead.
