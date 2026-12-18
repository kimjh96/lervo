import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { EventEnvelope } from "@lervo/schemas";
import type { EventStore } from "@lervo/storage-contract";

import { EXECUTION_EVENT_SOURCE_ADAPTER } from "./execution-event-evidence.js";

export const EXECUTION_EVIDENCE_ANCHOR_PATH =
  ".lervo/state/knowledge/execution-evidence-anchor.json";

/** How long an anchor stands before one collection walks and verifies the whole history again. */
export const EXECUTION_EVIDENCE_AUDIT_MS = 24 * 60 * 60 * 1_000;

/**
 * ADR-0778: the last event through which a collection verified every execution event, and when the
 * whole history was last walked. Private, rebuildable state: losing it costs one full walk.
 */
export interface ExecutionEvidenceAnchor {
  schemaVersion: 1;
  adapter: string;
  projectId: string;
  seq: number;
  eventId: string;
  eventHash: string;
  auditedAt: string;
}

function isAnchor(value: unknown): value is ExecutionEvidenceAnchor {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    item.schemaVersion === 1 &&
    typeof item.adapter === "string" &&
    typeof item.projectId === "string" &&
    Number.isSafeInteger(item.seq) &&
    (item.seq as number) >= 1 &&
    typeof item.eventId === "string" &&
    typeof item.eventHash === "string" &&
    typeof item.auditedAt === "string" &&
    Number.isFinite(Date.parse(item.auditedAt))
  );
}

/**
 * The recorded anchor, or null when there is none or its bytes are not an anchor; either costs one
 * full walk. A file that cannot be read for another reason, such as a permission, throws as itself.
 */
export function readExecutionEvidenceAnchor(root: string): ExecutionEvidenceAnchor | null {
  let text: string;
  try {
    text = readFileSync(resolve(root, EXECUTION_EVIDENCE_ANCHOR_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isAnchor(value) ? value : null;
  } catch {
    // Bytes that do not parse are no anchor, as bytes of another shape are not.
    return null;
  }
}

/** Replaces the anchor whole. A failed write throws as itself, so it never repeats unseen. */
export function writeExecutionEvidenceAnchor(root: string, anchor: ExecutionEvidenceAnchor): void {
  const path = resolve(root, EXECUTION_EVIDENCE_ANCHOR_PATH);
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(temporary, `${JSON.stringify(anchor)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

/** The anchor that records `head`, keeping the audit time of the walk that verified the prefix. */
export function anchorAt(head: EventEnvelope, auditedAt: Date): ExecutionEvidenceAnchor {
  return {
    schemaVersion: 1,
    adapter: EXECUTION_EVENT_SOURCE_ADAPTER,
    projectId: head.projectId,
    seq: head.seq,
    eventId: head.eventId,
    eventHash: head.eventHash,
    auditedAt: auditedAt.toISOString(),
  };
}

/**
 * Whether a collection may start after `anchor` instead of the first event. The store must still
 * hold the anchor event at its sequence with its hash; because each hash covers its predecessor's,
 * the whole verified prefix is then the one this store holds. The head must not be behind it, the
 * audit must be younger than a day and not in the future, and the store must offer the reads the
 * resumed collection needs.
 */
export function usableExecutionEvidenceAnchor(input: {
  events: Partial<Pick<EventStore, "get" | "listNewestFirst">>;
  anchor: ExecutionEvidenceAnchor | null;
  head: EventEnvelope;
  now: Date;
}): ExecutionEvidenceAnchor | null {
  const { anchor, head } = input;
  if (anchor === null || input.events.get === undefined) return null;
  if (input.events.listNewestFirst === undefined) return null;
  const age = input.now.getTime() - Date.parse(anchor.auditedAt);
  if (
    anchor.adapter !== EXECUTION_EVENT_SOURCE_ADAPTER ||
    anchor.projectId !== head.projectId ||
    anchor.seq > head.seq ||
    !(age >= 0 && age < EXECUTION_EVIDENCE_AUDIT_MS)
  )
    return null;
  const stored = input.events.get(anchor.eventId);
  return stored !== null &&
    stored.seq === anchor.seq &&
    stored.eventHash === anchor.eventHash &&
    stored.projectId === anchor.projectId
    ? anchor
    : null;
}
