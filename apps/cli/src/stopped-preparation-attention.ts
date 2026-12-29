// What stopped knowledge preparations could not store (ADR-0838, item 4), as attention issues. A
// query or a lint that ends names it in its answer; one that is stopped every time has no answer,
// and until its caches are stored each one after it reads the same files again.
import {
  readStoppedPreparationRecords,
  type StoppedPreparationRecord,
} from "@lervo/repository-knowledge";

import { unstoredCacheCause } from "./knowledge-query-output.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];
type Code = StoppedPreparationRecord["unstored"]["code"];

const AGAIN = "until it is stored, each query and lint prepares again what this cache would hold";
const LEAVES = "the issue leaves once a query or lint stores the cache or completes";

// Each reason a cache is not stored for has its command; a new reason fails the type check here.
const COMMANDS: Record<Code, string> = {
  preparation_cache_directory_unsafe: `make .lervo/state/knowledge/indexes/query-preparation a folder that is not a link, or remove what stands in its place; ${AGAIN}; ${LEAVES}`,
  preparation_cache_write_failed: `let Lervo write .lervo/state/knowledge/indexes/query-preparation, and free disk space if the detail names ENOSPC; ${AGAIN}; ${LEAVES}`,
  preparation_cache_oversize: `report it to the Lervo maintainers: the cache is larger than one is kept at; ${AGAIN}`,
  preparation_cache_history_moved: `no action is needed: the next lint reads the history again; ${LEAVES}`,
};

const UNREAD =
  "let Lervo read the path in the detail, or remove it if it is not a file Lervo wrote; until then, what stopped queries and lints could not store is unknown";

/** One issue per cache a stopped preparation left unstored, and one per record that does not read. */
export async function readStoppedPreparationAttention(root: string): Promise<Issue[]> {
  const { records, unread } = await readStoppedPreparationRecords(root);
  return [
    ...records.map(({ at, unstored }) => ({
      code: `stopped_${unstored.code}`,
      command: COMMANDS[unstored.code],
      detail: [unstored.cache, unstoredCacheCause(unstored), `stopped at ${at}`].join(" · "),
    })),
    ...unread.map(({ path, reason }) => ({
      code: "stopped_preparation_unread",
      command: UNREAD,
      detail: `${path} · ${reason}`,
    })),
  ];
}
