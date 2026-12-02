// The owner's record of wakes Lervo could not deliver (ADR-0696): a commitment's wake that no
// session of its holder took after the delivery bound. `event_resume` is CLI 0.80.0's record; its
// commitments wake through `captured_wake` now (ADR-0699), and the first look removes it. The core-link resident keeps one private record per source while such a wake
// waits, keeps trying it, and removes the record once every named wake is delivered. It holds
// identifiers, an enumerated source, and times, never commitment text.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { CommitmentDeliveryFailedAttentionItemV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

export type CommitmentDeliverySource = CommitmentDeliveryFailedAttentionItemV1["source"];

export const COMMITMENT_DELIVERY_SOURCES: readonly CommitmentDeliverySource[] = [
  "captured_wake",
  "event_resume",
];
const ITEM_ID = /^memory_[a-f0-9]{24}$/u;

export interface CommitmentDeliveryFailures {
  readonly source: CommitmentDeliverySource;
  readonly commitmentIds: readonly string[];
  readonly since: string;
  readonly lastAt: string;
}

/** The private record of one source's undelivered wakes. */
export const commitmentDeliveryFailuresPath = (root: string, source: CommitmentDeliverySource) =>
  resolve(root, `.lervo/state/knowledge/agent-memory/gate/delivery-failed-${source}.json`);

/** One source's record, or null when none is kept or it does not read as one. */
export async function readCommitmentDeliveryFailures(
  root: string,
  source: CommitmentDeliverySource,
): Promise<CommitmentDeliveryFailures | null> {
  const file = await readPrivateJsonFile(commitmentDeliveryFailuresPath(root, source), 64 * 1024);
  if (file.status !== "read") return null;
  const value = file.value as Partial<Record<keyof CommitmentDeliveryFailures, unknown>> | null;
  if (
    value === null ||
    typeof value !== "object" ||
    value.source !== source ||
    !Array.isArray(value.commitmentIds) ||
    value.commitmentIds.length === 0 ||
    !value.commitmentIds.every((id) => typeof id === "string" && ITEM_ID.test(id)) ||
    typeof value.since !== "string" ||
    typeof value.lastAt !== "string"
  )
    return null;
  return {
    source,
    commitmentIds: value.commitmentIds as string[],
    since: value.since,
    lastAt: value.lastAt,
  };
}

/** Both sources' records, each null when none is kept. */
export async function readAllCommitmentDeliveryFailures(
  root: string,
): Promise<CommitmentDeliveryFailures[]> {
  const found = await Promise.all(
    COMMITMENT_DELIVERY_SOURCES.map((source) =>
      readCommitmentDeliveryFailures(root, source).catch(() => null),
    ),
  );
  return found.filter((each): each is CommitmentDeliveryFailures => each !== null);
}

/**
 * Keeps the record of the wakes that reached the delivery bound, from the first one of a run of
 * failures, or removes it when none waits. Answers false when the record could not be written.
 */
export async function noteCommitmentDeliveryFailures(
  root: string,
  source: CommitmentDeliverySource,
  itemIds: readonly string[],
  now: Date,
): Promise<boolean> {
  try {
    const path = commitmentDeliveryFailuresPath(root, source);
    if (itemIds.length === 0) {
      await rm(path, { force: true });
      return true;
    }
    const earlier = await readCommitmentDeliveryFailures(root, source);
    await writePrivateJsonFile(path, {
      schemaVersion: 1,
      source,
      commitmentIds: [...new Set(itemIds)].slice(0, 64),
      since: earlier?.since ?? now.toISOString(),
      lastAt: now.toISOString(),
    });
    return true;
  } catch {
    return false;
  }
}

/** One owner item per source while wakes wait for a session to take them. */
export function commitmentDeliveryAttentionItems(
  found: readonly CommitmentDeliveryFailures[] | null | undefined,
): CommitmentDeliveryFailedAttentionItemV1[] {
  return (found ?? []).map((each) => {
    const count = each.commitmentIds.length;
    const what =
      each.source === "captured_wake"
        ? `wake the holder${count === 1 ? "" : "s"} of ${count} captured commitment${count === 1 ? "" : "s"}`
        : `resume ${count} commitment${count === 1 ? "" : "s"} whose wait ended`;
    return {
      schemaVersion: 1,
      kind: "commitment_delivery_failed",
      itemId: `commitment_delivery_failed_${each.source}`,
      state: "action_required",
      reason: "delivery_failed",
      source: each.source,
      commitmentIds: [...each.commitmentIds],
      since: each.since,
      lastAt: each.lastAt,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Since ${each.since}, no session of the agent took Lervo's line to ${what}, after 8 ` +
        `attempts. Lervo keeps trying every 15 minutes. Open the agent's conversation, or ` +
        `message the agent there, so a session can take the work.`,
    };
  });
}
