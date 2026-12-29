// What stopped knowledge preparations could not store (ADR-0838, item 4), as attention issues. A
// query or a lint that ends names it in its answer; one that is stopped every time has no answer,
// and until its caches are stored each one after it reads the same files again.
import { join } from "node:path";

import {
  PREPARATION_CACHE_DIRECTORY,
  readStoppedPreparationRecords,
  type StoppedPreparationRecord,
} from "@lervo/repository-knowledge";

import { unstoredCacheCause } from "./knowledge-query-output.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];
type Code = StoppedPreparationRecord["unstored"]["code"];

const AGAIN = "until it is stored, each query and lint prepares again what this cache would hold";
const LEAVES = "the issue leaves once a query or lint that tries the cache stores it or completes";

// Each reason a cache is not stored for has its command; a new reason fails the type check here.
const COMMANDS: Record<Code, (caches: string) => string> = {
  preparation_cache_directory_unsafe: (caches) =>
    `make ${caches} a folder that is not a link, or remove what stands in its place; ${AGAIN}; ${LEAVES}`,
  preparation_cache_write_failed: (caches) =>
    `let Lervo write ${caches}, and free disk space if the detail names ENOSPC; ${AGAIN}; ${LEAVES}`,
  preparation_cache_oversize: () =>
    `report it to the Lervo maintainers: the cache is larger than one is kept at; ${AGAIN}`,
};

const UNREAD =
  "let Lervo read the path in the detail, or remove it if it is not a file Lervo wrote; until then, what stopped queries and lints could not store is unknown";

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
      command: COMMANDS[unstored.code](join(root, PREPARATION_CACHE_DIRECTORY)),
      detail: [unstored.cache, unstoredCacheCause(unstored), `last tried at ${at}`].join(" · "),
    })),
    ...unread.map(({ path, reason }) => ({
      code: "stopped_preparation_unread",
      command: UNREAD,
      detail: `${join(root, path)} · ${reason}`,
    })),
  ];
}
