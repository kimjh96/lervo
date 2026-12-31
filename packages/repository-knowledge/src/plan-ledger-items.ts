// ADR-0563: the plan ledger as its readers see it, over the items a fold holds. The fold keeps the
// items with the work records (ADR-0826), so a lookup reads its item and that item's ancestors,
// and the open items come from a kept index; only a whole list reads every item.
import { inOneOrder } from "@lervo/name-order-contract";

import {
  foldPlanItem,
  planItemOpen,
  type PlanItem,
  type PlanItemEvidence,
  type PlanLedger,
  type PlanLedgerEvent,
} from "./plan-ledger.js";
import { OPEN_PLAN_ITEMS, PLAN_ITEM_SHAPE } from "./work-ledger-kept.js";
import { LayeredMap, type IndexedMap } from "./work-ledger-layers.js";

/** Folds ledger events in sequence order into a ledger (see `foldPlanItem`). */
export function foldPlanLedger(events: Iterable<PlanLedgerEvent>): PlanLedger {
  const items = LayeredMap.empty(PLAN_ITEM_SHAPE);
  for (const event of events) foldPlanItem(items, event);
  return planLedgerOf(items);
}

/**
 * The ledger of folded items. Each item it gives is a frozen copy whose parent is checked: a parent
 * that does not exist leaves the item at the root, and a cycle of parents is broken at the item of
 * the cycle captured first (then by item ID), which frees the rest of it. Each item's parent is
 * decided from its own ancestors only, so a lookup never reads the whole ledger and the answer does
 * not depend on which item was read first.
 */
export function planLedgerOf(folded: IndexedMap<PlanItem>): PlanLedger {
  return { items: new PlanItems(folded) };
}

/** The open items of `ledger`; a ledger from `planLedgerOf` reads them from its kept index. */
export function openPlanItems(ledger: PlanLedger): PlanItem[] {
  if (ledger.items instanceof PlanItems) return ledger.items.open();
  return [...ledger.items.values()].filter(planItemOpen);
}

class PlanItems implements ReadonlyMap<string, PlanItem> {
  /** The items given so far; every reader gets the same frozen copy. */
  private readonly given = new Map<string, PlanItem>();

  constructor(private readonly folded: IndexedMap<PlanItem>) {}

  get size(): number {
    return this.folded.size;
  }

  has(itemId: string): boolean {
    return this.folded.has(itemId);
  }

  get(itemId: string): PlanItem | undefined {
    const known = this.given.get(itemId);
    if (known !== undefined) return known;
    const item = this.folded.get(itemId);
    return item === undefined ? undefined : this.give(item);
  }

  /** The items still open, in the ledger's order; it reads the kept index, not every item. */
  open(): PlanItem[] {
    return this.folded
      .indexed(OPEN_PLAN_ITEMS)
      .map(([itemId, item]) => this.given.get(itemId) ?? this.give(item));
  }

  /** Every item in the ledger's order: a whole read. */
  *entries(): MapIterator<[string, PlanItem]> {
    for (const [itemId, item] of this.folded)
      yield [itemId, this.given.get(itemId) ?? this.give(item)];
    return undefined;
  }

  *keys(): MapIterator<string> {
    for (const [itemId] of this.entries()) yield itemId;
    return undefined;
  }

  *values(): MapIterator<PlanItem> {
    for (const [, item] of this.entries()) yield item;
    return undefined;
  }

  [Symbol.iterator](): MapIterator<[string, PlanItem]> {
    return this.entries();
  }

  forEach(
    each: (item: PlanItem, itemId: string, map: ReadonlyMap<string, PlanItem>) => void,
  ): void {
    for (const [itemId, item] of this.entries()) each(item, itemId, this);
  }

  private give(item: PlanItem): PlanItem {
    const given = frozenItem(item, this.parentOf(item));
    this.given.set(item.itemId, given);
    return given;
  }

  /** The parent `item` is shown under, read from its ancestors only. */
  private parentOf(item: PlanItem): string | null {
    const parentId = item.parentId;
    if (parentId === null || !this.folded.has(parentId)) return null;
    const chain: PlanItem[] = [item];
    const places = new Map([[item.itemId, 0]]);
    for (let id: string | null = parentId; id !== null;) {
      const place = places.get(id);
      // Back at `item`: it is in a cycle, which breaks at the member captured first.
      if (place === 0) return chain.reduce(capturedFirst) === item ? null : parentId;
      // A cycle above `item`, which breaks there; `item` keeps its parent.
      if (place !== undefined) return parentId;
      const ancestor = this.folded.get(id);
      // A missing parent further up moves that ancestor to the root, not `item`.
      if (ancestor === undefined) return parentId;
      places.set(id, chain.length);
      chain.push(ancestor);
      id = ancestor.parentId;
    }
    return parentId;
  }
}

function capturedFirst(left: PlanItem, right: PlanItem): PlanItem {
  const order =
    inOneOrder(left.capturedAt, right.capturedAt) || inOneOrder(left.itemId, right.itemId);
  return order <= 0 ? left : right;
}

function frozenItem(item: PlanItem, parentId: string | null): PlanItem {
  return Object.freeze({
    ...item,
    parentId,
    source: Object.freeze({ ...item.source }),
    closed:
      item.closed === null
        ? null
        : Object.freeze({
            ...item.closed,
            evidence: Object.freeze(
              item.closed.evidence.map((evidence) => Object.freeze({ ...evidence })),
            ) as PlanItemEvidence[],
          }),
  });
}
