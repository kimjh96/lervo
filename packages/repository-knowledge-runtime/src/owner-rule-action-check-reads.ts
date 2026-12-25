// ADR-0855 section 6: reads the `knowledge.action.checked` records a day's report counts. Events
// carry no time of their append, and a replayed marker line is appended with the earlier time it
// names, so no record's time bounds where a scan may stop. A scan instead starts after the newest
// record an earlier report read before the window began: every record of the window was appended
// after that one. Its cost follows the records since then, not the store's whole history.
import {
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";

import type { KnowledgeActionCheckFailureCause } from "./knowledge-action-check.js";
import type { ActionCheckRecord } from "./owner-rule-action-checks.js";

const PAGE = 1000;
const TYPE = "knowledge.action.checked";
const CAUSES: readonly string[] = [
  "deadline",
  "lervo_missing",
  "gate_failed",
  "check_failed",
  "session_unreadable",
] satisfies readonly KnowledgeActionCheckFailureCause[];

/** The records a scan read, and the newest record it saw, or null when the store held none. */
export interface ActionCheckScan {
  records: ActionCheckRecord[];
  /** The scan read every record after this sequence number. */
  afterSeq: number;
  throughSeq: number | null;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const either = <T extends string>(value: unknown, values: readonly T[]): T | null =>
  typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : null;

/** One record's payload as the report reads it, or null for one that does not read as a check. */
function actionCheckRecord(payload: Record<string, unknown>): ActionCheckRecord | null {
  const occurredAt = text(payload.occurredAt);
  const checkoutDigest = text(payload.checkoutDigest);
  const action = text(payload.action);
  const enforcementPoint = text(payload.enforcementPoint);
  const outcome = either(payload.outcome, ["allowed", "held", "failed_open"] as const);
  if (occurredAt === null || Number.isNaN(Date.parse(occurredAt))) return null;
  if (checkoutDigest === null || action === null || enforcementPoint === null || outcome === null)
    return null;
  return {
    occurredAt,
    sessionDigest: text(payload.sessionDigest),
    checkoutDigest,
    action,
    enforcementPoint,
    outcome,
    failedOpenCause: either(
      payload.failedOpenCause,
      CAUSES,
    ) as KnowledgeActionCheckFailureCause | null,
    lateOutcome: either(payload.lateOutcome, ["allowed", "held"] as const),
    checkId: text(payload.checkId),
  };
}

/**
 * The action check records after `afterSeq` whose time is in `[from, to)`, read oldest first by
 * type. A record that does not read as a check is left out.
 */
export function scanActionCheckRecords(
  storage: Pick<KnowledgeStoreStorage, "events">,
  window: { from: string; to: string; afterSeq: number },
): ActionCheckScan {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const records: ActionCheckRecord[] = [];
  let throughSeq: number | null = null;
  for (let afterSeq = window.afterSeq; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [TYPE] });
    for (const event of page) {
      throughSeq = event.seq;
      const record = actionCheckRecord(event.payload as Record<string, unknown>);
      if (record === null) continue;
      const at = Date.parse(record.occurredAt);
      if (at >= from && at < to) records.push(record);
    }
    if (page.length < PAGE) return { records, afterSeq: window.afterSeq, throughSeq };
    afterSeq = page.at(-1)!.seq;
  }
}

/** The scan over the knowledge store this checkout reads. */
export async function readActionCheckRecords(
  root: string,
  window: { from: string; to: string; afterSeq: number },
): Promise<ActionCheckScan> {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return scanActionCheckRecords(storage, window);
  } finally {
    await storage.close().catch(() => undefined);
  }
}
