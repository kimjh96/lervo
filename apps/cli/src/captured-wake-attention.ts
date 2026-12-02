// The owner's record of captured commitments' wakes that wait (ADR-0696, "What the gate sees"). The
// core-link resident keeps it while a wake's record cannot be written, or the wake records cannot
// be read, and removes it at the first look that can wake again. It holds identifiers, an
// enumerated reason, and times, never commitment text.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { CommitmentWakeUnrecordedAttentionItemV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import type { CapturedWakeMiss } from "./captured-wake.js";

export const CAPTURED_WAKE_MISSES = ".lervo/state/knowledge/agent-memory/gate/wake-misses.json";
const MISS_REASONS: readonly string[] = [
  "record_unwritable",
  "records_unreadable",
  "store_unreadable",
] satisfies readonly CapturedWakeMiss[];
const ITEM_ID = /^memory_[a-f0-9]{24}$/u;

export interface CapturedWakeMisses {
  readonly reason: CapturedWakeMiss;
  readonly commitmentIds: readonly string[];
  readonly since: string;
  readonly lastAt: string;
}

const missesPath = (root: string) => resolve(root, CAPTURED_WAKE_MISSES);

/** The record, or null when none is kept or it does not read as one. */
export async function readCapturedWakeMisses(root: string): Promise<CapturedWakeMisses | null> {
  const file = await readPrivateJsonFile(missesPath(root), 64 * 1024);
  if (file.status !== "read") return null;
  const value = file.value as Partial<Record<keyof CapturedWakeMisses, unknown>> | null;
  if (
    value === null ||
    typeof value !== "object" ||
    !MISS_REASONS.includes(value.reason as string) ||
    !Array.isArray(value.commitmentIds) ||
    !value.commitmentIds.every((id) => typeof id === "string" && ITEM_ID.test(id)) ||
    typeof value.since !== "string" ||
    typeof value.lastAt !== "string"
  )
    return null;
  return {
    reason: value.reason as CapturedWakeMiss,
    commitmentIds: value.commitmentIds as string[],
    since: value.since,
    lastAt: value.lastAt,
  };
}

/**
 * Keeps the record of this look's miss, from the first look of a run of misses, or removes it
 * when the look woke every holder it could. Answers false when the record could not be written.
 */
export async function noteCapturedWakeMiss(
  root: string,
  miss: { reason: CapturedWakeMiss; itemIds: readonly string[] } | null,
  now: Date,
): Promise<boolean> {
  try {
    if (miss === null) {
      await rm(missesPath(root), { force: true });
      return true;
    }
    const earlier = await readCapturedWakeMisses(root);
    const record: CapturedWakeMisses = {
      reason: miss.reason,
      commitmentIds: [...new Set(miss.itemIds)].slice(0, 64),
      since: earlier?.since ?? now.toISOString(),
      lastAt: now.toISOString(),
    };
    await writePrivateJsonFile(missesPath(root), { schemaVersion: 1, ...record });
    return true;
  } catch {
    return false;
  }
}

/** One owner item while wakes wait for their record. */
export function capturedWakeAttentionItems(
  found: CapturedWakeMisses | null | undefined,
): CommitmentWakeUnrecordedAttentionItemV1[] {
  if (found === null || found === undefined) return [];
  const count = found.commitmentIds.length;
  const what =
    found.reason === "record_unwritable"
      ? `could not record the wake of ${count} captured commitment${count === 1 ? "" : "s"}`
      : found.reason === "records_unreadable"
        ? "could not read its records of earlier wakes"
        : "could not read the agents' commitments";
  return [
    {
      schemaVersion: 1,
      kind: "commitment_wake_unrecorded",
      itemId: `commitment_wake_unrecorded_${found.reason}`,
      state: "action_required",
      reason: found.reason,
      commitmentIds: [...found.commitmentIds],
      since: found.since,
      lastAt: found.lastAt,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Since ${found.since}, Lervo ${what}, so it woke no agent for captured commitments ` +
        `and tries again, backing off. Check that the repository's event store and Lervo state ` +
        `are readable and writable; each holder still meets its commitments at its next turn's end.`,
    },
  ];
}
