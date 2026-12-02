// The owner's record of captured commitments' wakes that wait (ADR-0696, "What the gate sees"). The
// core-link resident rewrites it at each look of a repository with the reasons wakes wait there: a
// record that could not be written, records or a store that could not be read, or a delivery that
// keeps failing. A look with none removes it. It holds identifiers, enumerated reasons, and times,
// never commitment text.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { CommitmentWakeMissedAttentionItemV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import type { CapturedWakeMiss, CapturedWakeMissNote } from "./captured-wake.js";

export const CAPTURED_WAKE_MISSES = ".lervo/state/knowledge/agent-memory/gate/wake-misses.json";
const MISS_REASONS: readonly string[] = [
  "record_unwritable",
  "records_unreadable",
  "store_unreadable",
  "delivery_failed",
] satisfies readonly CapturedWakeMiss[];
const ITEM_ID = /^memory_[a-f0-9]{24}$/u;
/** The most commitments one reason names. */
const NAMED = 64;

/** One reason wakes wait, from the first look that found it in this run of misses. */
export interface CapturedWakeMisses {
  readonly reason: CapturedWakeMiss;
  readonly commitmentIds: readonly string[];
  readonly since: string;
  readonly lastAt: string;
}

const missesPath = (root: string) => resolve(root, CAPTURED_WAKE_MISSES);

function validMiss(value: unknown): value is CapturedWakeMisses {
  const miss = value as Partial<Record<keyof CapturedWakeMisses, unknown>> | null;
  return (
    miss !== null &&
    typeof miss === "object" &&
    MISS_REASONS.includes(miss.reason as string) &&
    Array.isArray(miss.commitmentIds) &&
    miss.commitmentIds.every((id) => typeof id === "string" && ITEM_ID.test(id)) &&
    typeof miss.since === "string" &&
    typeof miss.lastAt === "string"
  );
}

/** The kept reasons, or none when no record is kept or it does not read as one. */
export async function readCapturedWakeMisses(root: string): Promise<CapturedWakeMisses[]> {
  const file = await readPrivateJsonFile(missesPath(root), 64 * 1024);
  if (file.status !== "read") return [];
  const misses = (file.value as { misses?: unknown } | null)?.misses;
  return (Array.isArray(misses) ? misses : []).filter(validMiss).map((miss) => ({
    reason: miss.reason,
    commitmentIds: [...miss.commitmentIds],
    since: miss.since,
    lastAt: miss.lastAt,
  }));
}

/**
 * Keeps this look's reasons, each from the first look that found it, or removes the record when
 * the look found none. Answers false when the record could not be written.
 */
export async function noteCapturedWakeMiss(
  root: string,
  misses: readonly CapturedWakeMissNote[],
  now: Date,
): Promise<boolean> {
  try {
    if (misses.length === 0) {
      await rm(missesPath(root), { force: true });
      return true;
    }
    const earlier = await readCapturedWakeMisses(root);
    const kept: CapturedWakeMisses[] = misses.map(({ reason, itemIds }) => ({
      reason,
      commitmentIds: [...new Set(itemIds)].slice(0, NAMED),
      since: earlier.find((miss) => miss.reason === reason)?.since ?? now.toISOString(),
      lastAt: now.toISOString(),
    }));
    await writePrivateJsonFile(missesPath(root), { schemaVersion: 1, misses: kept });
    return true;
  } catch {
    return false;
  }
}

function instruction(found: CapturedWakeMisses): string {
  const count = found.commitmentIds.length;
  const commitments = `${count} captured commitment${count === 1 ? "" : "s"}`;
  if (found.reason === "delivery_failed")
    return (
      `Since ${found.since}, no session of the agents holding ${commitments} took Lervo's wake ` +
      `after repeated tries, so they wait. Lervo still tries every 15 minutes; opening a ` +
      `conversation with each agent lets its session take the wake.`
    );
  if (found.reason === "record_unwritable")
    return (
      `Since ${found.since}, Lervo could not record the wake of ${commitments}, so it woke no ` +
      `agent for them and tries again, backing off. Check that the repository's event store is ` +
      `writable; each holder still meets its commitments at its next turn's end.`
    );
  const unread =
    found.reason === "records_unreadable"
      ? "its records of earlier wakes"
      : "the agents' commitments";
  return (
    `Since ${found.since}, Lervo could not read ${unread}, so it woke no agent for captured ` +
    `commitments and tries again, backing off. Check that the repository's event store and ` +
    `Lervo state are readable; each holder still meets its commitments at its next turn's end.`
  );
}

/** One owner item per reason wakes wait for. */
export function capturedWakeAttentionItems(
  found: readonly CapturedWakeMisses[] | null | undefined,
): CommitmentWakeMissedAttentionItemV1[] {
  return (found ?? []).map((miss) => ({
    schemaVersion: 1,
    kind: "commitment_wake_missed",
    itemId: `commitment_wake_missed_${miss.reason}`,
    state: "action_required",
    reason: miss.reason,
    commitmentIds: [...miss.commitmentIds],
    since: miss.since,
    lastAt: miss.lastAt,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction: instruction(miss),
  }));
}
