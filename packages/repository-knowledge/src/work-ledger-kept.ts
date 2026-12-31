// ADR-0826: how a work ledger stands as the rows of a kept fold. A ledger read from a kept head
// holds each map's rows and only the changes folded since; a keep writes those changes, the kept
// indexes, and the new links. Where the rows live, and when a fold is kept, is the runtime's.
import { planItemOpen, type PlanItem } from "./plan-ledger.js";
import {
  LayeredMap,
  LayeredSet,
  type KeptMapRows,
  type LayerChange,
  type LayerShape,
} from "./work-ledger-layers.js";
import type { WorkLedger, WorkMessage, WorkRecord, WorkWait } from "./work-record.js";

/** This module decides which maps and indexes a kept fold holds (WORK_LEDGER_FOLD_MODULES). */
export const WORK_LEDGER_KEPT_MODULE: string = import.meta.url;

/** The kept index of the records whose state is `open`. */
export const OPEN_RECORDS = "open";
/** The kept link from a record to the record it was assigned under. */
export const PARENT_LINK = "parent";
/** The kept link from a review to the record it reviews. */
export const REVIEWS_LINK = "reviews";
/** The kept link from a record to the conversation its worker works in. */
export const WORKER_CONVERSATION_LINK = "workerConversation";
/** The kept index of the waits that still hold. */
export const HELD_WAITS = "held";
/** The kept link from a record to when it last changed: an ISO time, which sorts as it reads. */
export const CHANGED_AT_LINK = "changedAt";
/** The kept link from a record to the place of its last change in the store's order. */
export const CHANGED_ORDER_LINK = "changedOrder";

/** The kept link from one of the owner's messages to the record it changed. */
export const MESSAGE_RECORD_LINK = "record";

/** The kept index of the plan items still open: `candidate`, `open`, or `in_progress`. */
export const OPEN_PLAN_ITEMS = "open";

/** Digits a place in the store's order is written in, so its link sorts as the number does. */
const ORDER_DIGITS = 16;

/** A place in the store's order as its link names it. */
export function orderTarget(order: number): string {
  return String(order).padStart(ORDER_DIGITS, "0");
}

export const RECORD_SHAPE: LayerShape<WorkRecord> = {
  indexes: { [OPEN_RECORDS]: (record) => record.state === "open" },
  links: {
    [PARENT_LINK]: (record) => record.parentId,
    [REVIEWS_LINK]: (record) => record.reviews,
    [WORKER_CONVERSATION_LINK]: (record) => record.worker.workspaceId,
  },
};

export const WAIT_SHAPE: LayerShape<WorkWait> = {
  indexes: { [HELD_WAITS]: (wait) => wait.ended === null },
  links: {},
};

export const CHANGED_AT_SHAPE: LayerShape<string> = {
  indexes: {},
  links: { [CHANGED_AT_LINK]: (at) => at },
};

export const CHANGED_ORDER_SHAPE: LayerShape<number> = {
  indexes: {},
  links: { [CHANGED_ORDER_LINK]: orderTarget },
};

export const MESSAGE_SHAPE: LayerShape<WorkMessage> = {
  indexes: {},
  links: { [MESSAGE_RECORD_LINK]: (message) => message.itemId },
};

export const PLAN_ITEM_SHAPE: LayerShape<PlanItem> = {
  indexes: { [OPEN_PLAN_ITEMS]: planItemOpen },
  links: {},
};

/** The shape of a map that keeps no index and no link. */
export function plainShape<V>(): LayerShape<V> {
  return { indexes: {}, links: {} };
}

/** The ledger's maps a kept fold holds as rows, by field name. */
export const WORK_LEDGER_MAPS = [
  "records",
  "called",
  "calledPlace",
  "sessions",
  "undelivered",
  "causedBy",
  "writtenBy",
  "notByWorker",
  "answered",
  "problemsGiven",
  "deliveredFrom",
  "handedFrom",
  "causes",
  "actedRevision",
  "askedRevision",
  "otherCallRevision",
  "changedAt",
  "resultsGiven",
  "resultOfVerdict",
  "verdictsNaming",
  "holds",
  "messages",
  "unbacked",
  "reached",
  "waits",
  "nextNamed",
  "shown",
  "pushed",
  "changedOrder",
  "planItems",
] as const satisfies readonly (keyof WorkLedger)[];
/** The ledger's sets a kept fold holds as rows whose value is `true`. */
export const WORK_LEDGER_SETS = [
  "forOwner",
  "questions",
] as const satisfies readonly (keyof WorkLedger)[];
export type WorkLedgerMapName = (typeof WORK_LEDGER_MAPS)[number];
export type WorkLedgerSetName = (typeof WORK_LEDGER_SETS)[number];

/** The rows of every ledger map and set at one kept head. */
export interface KeptLedgerRows {
  /** How many changes the fold had applied at the head (WorkLedger.changes). */
  readonly changes: number;
  map(name: WorkLedgerMapName | WorkLedgerSetName): KeptMapRows<unknown>;
}

function shapeOf(name: WorkLedgerMapName): LayerShape<unknown> {
  if (name === "records") return RECORD_SHAPE as LayerShape<unknown>;
  if (name === "waits") return WAIT_SHAPE as LayerShape<unknown>;
  if (name === "changedAt") return CHANGED_AT_SHAPE as LayerShape<unknown>;
  if (name === "changedOrder") return CHANGED_ORDER_SHAPE as LayerShape<unknown>;
  if (name === "messages") return MESSAGE_SHAPE as LayerShape<unknown>;
  if (name === "planItems") return PLAN_ITEM_SHAPE as LayerShape<unknown>;
  return plainShape();
}

/** The ledger at a kept head: each lookup reads its row there, and nothing is read before. */
export function workLedgerOver(rows: KeptLedgerRows): WorkLedger {
  const maps = Object.fromEntries(
    WORK_LEDGER_MAPS.map((name) => [name, LayeredMap.over(shapeOf(name), rows.map(name))]),
  );
  const sets = Object.fromEntries(
    WORK_LEDGER_SETS.map((name) => [name, LayeredSet.over(rows.map(name) as KeptMapRows<true>)]),
  );
  return { ...maps, ...sets, changes: rows.changes } as unknown as WorkLedger;
}

/** What one map or set changed since the head its ledger was read from, as a keep writes it. */
export interface KeptMapChanges {
  readonly name: WorkLedgerMapName | WorkLedgerSetName;
  readonly size: number;
  readonly nextPosition: number;
  readonly changed: readonly LayerChange<unknown>[];
  /** Each kept index's keys after the changes, in the map's order. */
  readonly members: Readonly<Record<string, readonly string[]>>;
  readonly links: readonly { link: string; target: string; key: string }[];
}

/**
 * What `ledger` changed since the head it was read from, map by map. A ledger folded without one
 * changed every key. Its cost follows the changes and the kept indexes, never the rows.
 */
export function workLedgerChanges(ledger: WorkLedger): {
  changes: number;
  maps: KeptMapChanges[];
} {
  const maps = WORK_LEDGER_MAPS.map((name): KeptMapChanges => {
    const map = layered(ledger[name], name);
    return {
      name,
      size: map.size,
      nextPosition: map.nextPosition,
      changed: [...map.changes()],
      members: map.keptIndexes(),
      links: [...map.changedLinks()],
    };
  });
  const sets = WORK_LEDGER_SETS.map((name): KeptMapChanges => {
    const set = ledger[name];
    if (!(set instanceof LayeredSet)) throw new TypeError(`The ledger's ${name} is not kept.`);
    return {
      name,
      size: set.size,
      nextPosition: set.nextPosition,
      changed: [...set.changes()],
      members: {},
      links: [],
    };
  });
  return { changes: ledger.changes, maps: [...maps, ...sets] };
}

function layered(map: ReadonlyMap<string, unknown>, name: string): LayeredMap<unknown> {
  // A ledger is kept only as a fold made it; one put together elsewhere is not a fold to keep.
  if (!(map instanceof LayeredMap)) throw new TypeError(`The ledger's ${name} is not kept.`);
  return map as LayeredMap<unknown>;
}
