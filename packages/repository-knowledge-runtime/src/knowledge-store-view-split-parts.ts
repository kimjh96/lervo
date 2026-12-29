// The parts of a split that its source gave up (knowledge-store.md "Convergence under store
// authority"). A part is a proposal for a file no commit holds, so it stays pending whatever a
// commit does to the source, while the source's own proposal ends there. The view would then hold
// the source's new text beside outdated copies of its old one.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  documentNormalizationSplit,
  partsOfUndoneSplits,
  sha256,
  type SplitSourceState,
} from "@lervo/repository-knowledge";

import { NORMALIZATION_RECORD_ROOT } from "./knowledge-output-selection.js";
import {
  checkoutDigest,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { committedFiles } from "./knowledge-store-view-git.js";
import { KnowledgeStoreError } from "./knowledge-store-writability.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

const MAXIMUM_CHANGES_PER_VERSION = 200;

/**
 * The pending proposals that create a part of a split no source holds any more. `entries` holds the
 * store's records and every pending proposal's bytes, as the view's base would set them.
 */
export async function undoneSplitParts(input: {
  checkoutRoot: string;
  head: string;
  entries: ReadonlyMap<string, Uint8Array | null>;
  proposals: readonly StoredDocumentProposal[];
  pending: readonly StoredDocumentProposal[];
}): Promise<StoredDocumentProposal[]> {
  const created = new Map(
    input.pending
      .filter((proposal) => proposal.baseHash === null && proposal.contentHash !== null)
      .map((proposal) => [proposal.path, proposal]),
  );
  if (created.size === 0) return [];
  const splits = [...input.entries].flatMap(([path, bytes]) => {
    if (bytes === null || !path.startsWith(NORMALIZATION_RECORD_ROOT)) return [];
    const split = documentNormalizationSplit(new TextDecoder().decode(bytes));
    return split?.partPaths.some((part) => created.has(part)) === true ? [split] : [];
  });
  if (splits.length === 0) return [];
  const committed = await committedFiles(input.checkoutRoot, input.head, [
    ...new Set(splits.map((split) => split.sourcePath)),
  ]);
  const proposed = new Set(input.proposals.map((proposal) => proposal.path));
  const source = (path: string): SplitSourceState => {
    const bytes = input.entries.has(path) ? input.entries.get(path) : committed.get(path);
    if (bytes != null) return { text: new TextDecoder().decode(bytes) };
    // A pending proposal removes the source, or nothing in the store tells why it is gone.
    if (input.entries.has(path) || !proposed.has(path)) return "left";
    return "undone";
  };
  const undone = partsOfUndoneSplits({ splits, parts: new Set(created.keys()), source });
  return [...undone].map((path) => created.get(path)!);
}

/**
 * Withdraws from the store the undone parts this checkout proposed, so a new split of the source
 * can take their paths. Another checkout's parts stay stored: its own commit may still hold the
 * split. Returns whether anything was withdrawn; a part another writer changed since it was read is
 * decided again by the next sync.
 */
export async function withdrawUndoneSplitParts(
  storage: KnowledgeStoreStorage,
  checkoutRoot: string,
  parts: readonly StoredDocumentProposal[],
): Promise<boolean> {
  const checkout = checkoutDigest(checkoutRoot);
  const own = parts.filter((part) => part.checkoutDigest === checkout);
  let withdrawn = false;
  for (let start = 0; start < own.length; start += MAXIMUM_CHANGES_PER_VERSION) {
    const batch = own.slice(start, start + MAXIMUM_CHANGES_PER_VERSION);
    const held = new Map(batch.map((part) => [part.itemId, part.itemContentHash]));
    const baseVersion = readKnowledgeStore(storage).version;
    try {
      const decision = await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(canonicalJson({ baseVersion, undoneParts: [...held] })).slice(7, 31)}`,
          origin: "lervo",
          baseVersion,
          afterRequestIds: [],
          changes: batch.map((part) => ({
            itemId: part.itemId,
            kind: "document_proposal" as const,
            contentHash: null,
          })),
        },
        contents: new Map(),
        writer: "local",
        whileItemsHold: held,
      });
      withdrawn ||= decision.outcome === "publish";
    } catch (error) {
      if (!(error instanceof KnowledgeStoreError) || error.code !== "knowledge_write_raced")
        throw error;
    }
  }
  return withdrawn;
}
