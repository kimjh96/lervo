// The owner's record of resumes event resume could not deliver (ADR-0696 part 2): a commitment
// whose forge wait ended, whose line no session of its holder took after the delivery bound. The
// core-link resident rewrites it whenever that set changes, keeps trying each resume every 15
// minutes, and removes the record once none waits. It holds identifiers and times, never
// commitment text.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { CommitmentResumeMissedAttentionItemV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

export const RESUME_MISSES = ".lervo/state/knowledge/agent-memory/gate/resume-misses.json";
const ITEM_ID = /^memory_[a-f0-9]{24}$/u;
/** The most commitments the record names. */
const NAMED = 64;

/** The resumes past the delivery bound, from the first one in this run of failures. */
export interface ResumeMisses {
  readonly commitmentIds: readonly string[];
  readonly since: string;
  readonly lastAt: string;
}

const missesPath = (root: string) => resolve(root, RESUME_MISSES);

/** The kept record, or null when none is kept or it does not read as one. */
export async function readResumeMisses(root: string): Promise<ResumeMisses | null> {
  const file = await readPrivateJsonFile(missesPath(root), 64 * 1024);
  if (file.status !== "read") return null;
  const value = file.value as Partial<Record<keyof ResumeMisses, unknown>> | null;
  if (
    value === null ||
    typeof value !== "object" ||
    !Array.isArray(value.commitmentIds) ||
    value.commitmentIds.length === 0 ||
    !value.commitmentIds.every((id) => typeof id === "string" && ITEM_ID.test(id)) ||
    typeof value.since !== "string" ||
    typeof value.lastAt !== "string"
  )
    return null;
  return {
    commitmentIds: [...(value.commitmentIds as string[])],
    since: value.since,
    lastAt: value.lastAt,
  };
}

/**
 * Keeps the resumes past the delivery bound, from the first record of this run of failures, or
 * removes the record when none waits. Answers false when the record could not be written.
 */
export async function noteResumeMisses(
  root: string,
  itemIds: readonly string[],
  now: Date,
): Promise<boolean> {
  try {
    if (itemIds.length === 0) {
      await rm(missesPath(root), { force: true });
      return true;
    }
    const earlier = await readResumeMisses(root);
    await writePrivateJsonFile(missesPath(root), {
      schemaVersion: 1,
      commitmentIds: [...new Set(itemIds)].slice(0, NAMED),
      since: earlier?.since ?? now.toISOString(),
      lastAt: now.toISOString(),
    });
    return true;
  } catch {
    return false;
  }
}

/** One owner item while resumes wait for a session to take them. */
export function resumeMissAttentionItems(
  found: ResumeMisses | null | undefined,
): CommitmentResumeMissedAttentionItemV1[] {
  if (found === null || found === undefined) return [];
  const count = found.commitmentIds.length;
  return [
    {
      schemaVersion: 1,
      kind: "commitment_resume_missed",
      itemId: "commitment_resume_missed_delivery_failed",
      state: "action_required",
      reason: "delivery_failed",
      commitmentIds: [...found.commitmentIds],
      since: found.since,
      lastAt: found.lastAt,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Since ${found.since}, no session of the agents holding ${count} commitment` +
        `${count === 1 ? "" : "s"} took Lervo's line that the event ${count === 1 ? "it" : "they"} ` +
        `waited on happened, after repeated tries, so ${count === 1 ? "it waits" : "they wait"}. ` +
        `Lervo still tries every 15 minutes; opening a conversation with each agent lets its ` +
        `session take the line.`,
    },
  ];
}
