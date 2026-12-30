// What knowledge preparations without an answer could not store (ADR-0838, item 4), as attention
// issues. A query or a lint that ends names it in its answer; one that is stopped every time and a
// hook's snapshot have none, and until the caches are stored each one after it reads the same files
// again.
import { join } from "node:path";

import { messageText } from "@lervo/message-catalog";
import {
  PREPARATION_CACHE_DIRECTORY,
  readStoppedPreparationRecords,
  type StoppedPreparationRecord,
} from "@lervo/repository-knowledge";

import { unstoredCacheCause } from "./knowledge-query-output.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];

// Each reason a cache is not stored for has its next step; a new reason fails the type check here.
const NEXT = {
  preparation_cache_directory_unsafe: "attention.stoppedPreparation.directoryUnsafeNext",
  preparation_cache_write_failed: "attention.stoppedPreparation.writeFailedNext",
  preparation_cache_oversize: "attention.stoppedPreparation.oversizeNext",
} as const satisfies Record<StoppedPreparationRecord["unstored"]["code"], string>;

/**
 * One issue per cache a stopped preparation left unstored, and one per record that does not read.
 * A lint keeps its caches in the checkout it runs in, so each of these checkouts is read once.
 */
export async function readStoppedPreparationAttention(
  checkouts: readonly string[],
): Promise<Issue[]> {
  return (await Promise.all([...new Set(checkouts)].map(checkoutIssues))).flat();
}

async function checkoutIssues(root: string): Promise<Issue[]> {
  const { records, unread } = await readStoppedPreparationRecords(root);
  return [
    ...records.map(({ at, unstored }) => ({
      code: `stopped_${unstored.code}`,
      command: messageText(NEXT[unstored.code], {
        caches: join(root, PREPARATION_CACHE_DIRECTORY),
      }),
      detail: messageText("attention.stoppedPreparation.detail", {
        cache: unstored.cache,
        cause: unstoredCacheCause(unstored),
        at,
      }),
    })),
    ...unread.map(({ path, reason }) => ({
      code: "stopped_preparation_unread",
      command: messageText("attention.stoppedPreparation.unreadNext"),
      detail: messageText("attention.stoppedPreparation.unreadDetail", {
        path: join(root, path),
        reason,
      }),
    })),
  ];
}
