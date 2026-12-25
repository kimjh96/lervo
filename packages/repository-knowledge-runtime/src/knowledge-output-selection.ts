import { createHash } from "node:crypto";
import {
  instructionBridgeEntrypoints,
  isInstructionBridgeRecordPath,
  rebindInstructionBridgeRecord,
} from "@lervo/repository-knowledge";

import { canonicalDraftKey } from "./canonical-disposition-ledger.js";

export const NORMALIZATION_RECORD_ROOT = ".lervo/knowledge/document-normalizations/";

const sha256 = (bytes: string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export interface KnowledgeOutputSelectionInput {
  dirty: ReadonlyMap<string, "deleted" | "present">;
  /** Committed `HEAD` content hash, or null when absent. */
  head: (path: string) => Promise<string | null>;
  current: (path: string) => string;
  /** Integrated draft `(path, hash)` keys mapped to the preimage hash they replaced. */
  drafts: ReadonlyMap<string, string | null>;
  /** Current reviewed normalization records with their exact source binding. */
  records: readonly {
    path: string;
    reviewedRewritePaths: readonly string[];
    source: { sourcePath: string; sourceContentHash: string };
  }[];
  /** Source binding of a deleted record as committed in `HEAD`. */
  deletedRecordSource: (path: string) => Promise<{ sourcePath: string } | null>;
  /** Committed bytes of an instruction bridge record, or null when absent. */
  committedBridge: (path: string) => Promise<Uint8Array | null>;
}

/**
 * Select dirty paths whose exact bytes are reviewed Lervo output over committed preimages:
 * integrated drafts, normalization of committed or drafted sources, and their records.
 * Content the developer has not committed is never selected. A selected entrypoint takes its
 * instruction bridge record along; when that record also binds uncommitted developer bytes, the
 * entrypoint waits, since committing it alone would leave the committed binding stale (ADR-0912).
 */
export async function selectSettledKnowledgeOutputs(
  input: KnowledgeOutputSelectionInput,
): Promise<string[]> {
  const selected = await reviewedOutputs(input, new Set());
  const bridges = await settledInstructionBridges(input, selected);
  const settled =
    bridges.waiting.size === 0 ? selected : await reviewedOutputs(input, bridges.waiting);
  return [...settled, ...bridges.records].sort();
}

/** The dirty bridge records that go with `selected`, and the entrypoints whose record cannot. */
async function settledInstructionBridges(
  input: KnowledgeOutputSelectionInput,
  selected: ReadonlySet<string>,
): Promise<{ records: string[]; waiting: Set<string> }> {
  const records: string[] = [];
  const waiting = new Set<string>();
  for (const [path, state] of input.dirty) {
    if (state !== "present" || !isInstructionBridgeRecordPath(path)) continue;
    const committed = await input.committedBridge(path);
    if (committed === null) continue;
    const entrypoints = instructionBridgeEntrypoints(committed);
    const settling = entrypoints.filter((name) => selected.has(name));
    if (settling.length === 0) continue;
    const after = new Map<string, string | null>();
    for (const name of entrypoints)
      after.set(name, selected.has(name) ? input.current(name) : await input.head(name));
    const rebound = rebindInstructionBridgeRecord(committed, (name) => after.get(name) ?? null);
    if (rebound !== null && sha256(rebound) === input.current(path)) records.push(path);
    else for (const name of settling) waiting.add(name);
  }
  return { records, waiting };
}

async function reviewedOutputs(
  input: KnowledgeOutputSelectionInput,
  waiting: ReadonlySet<string>,
): Promise<Set<string>> {
  const selected = new Set<string>();
  for (const [path, state] of input.dirty) {
    if (state !== "present" || waiting.has(path)) continue;
    const key = canonicalDraftKey(path, input.current(path));
    if (input.drafts.has(key) && input.drafts.get(key) === (await input.head(path)))
      selected.add(path);
  }
  // Accept committed bytes, or an integrated draft whose own preimage is committed.
  const committedSource = async (path: string, contentHash: string) => {
    const head = await input.head(path);
    const draft = canonicalDraftKey(path, contentHash);
    return head === contentHash || (input.drafts.has(draft) && input.drafts.get(draft) === head);
  };
  const committedSources = new Set<string>();
  for (const record of input.records) {
    if (record.reviewedRewritePaths.some((path) => waiting.has(path))) continue;
    if (!(await committedSource(record.source.sourcePath, record.source.sourceContentHash)))
      continue;
    committedSources.add(record.source.sourcePath);
    for (const path of [record.path, ...record.reviewedRewritePaths])
      if (input.dirty.get(path) === "present") selected.add(path);
    if (input.dirty.get(record.source.sourcePath) === "deleted")
      selected.add(record.source.sourcePath);
  }
  // A superseded record of the same committed source is retired with its replacement.
  for (const [path, state] of input.dirty) {
    if (state !== "deleted" || !path.startsWith(NORMALIZATION_RECORD_ROOT)) continue;
    const source = await input.deletedRecordSource(path);
    if (source && committedSources.has(source.sourcePath)) selected.add(path);
  }
  return selected;
}
