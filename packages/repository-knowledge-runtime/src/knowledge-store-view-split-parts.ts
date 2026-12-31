// The splits a commit undid (knowledge-store.md "Convergence under store authority"). A split is
// stored as one proposal for its source and one for each part. A part is a file no commit holds, so
// its proposal stays pending whatever a commit does to the source, while the source's own proposal
// ends there. The view would then hold the source's new text beside outdated copies of its old one.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  documentNormalizationSplit,
  partsOfUndoneSplits,
  sha256,
  splitHeldBy,
  splitPartNames,
  type DocumentNormalizationSplit,
} from "@lervo/repository-knowledge";

import { loadConvergenceDelegation } from "./delegation.js";
import { NORMALIZATION_RECORD_ROOT } from "./knowledge-output-selection.js";
import { endDocumentProposal } from "./knowledge-proposal-end.js";
import {
  checkoutDigest,
  readDocumentProposalContent,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import {
  committedFiles,
  committedMention,
  committedVersion,
  unmergedVersion,
} from "./knowledge-store-view-git.js";
import { KnowledgeStoreError } from "./knowledge-store-writability.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

const MAXIMUM_CHANGES_PER_VERSION = 200;

/** The proposals of the splits a commit undid. */
export interface UndoneSplits {
  /** The pending proposals of their parts, which the view leaves out. */
  parts: StoredDocumentProposal[];
  /**
   * What this checkout may withdraw: its own proposals among those, after the proposals for the
   * sources that still leave their text to them.
   */
  withdrawable: StoredDocumentProposal[];
}

const NONE: UndoneSplits = { parts: [], withdrawable: [] };
const textOf = (bytes: Uint8Array | null) =>
  bytes === null ? null : new TextDecoder().decode(bytes);

interface SplitSource {
  /** Whether the split still holds its parts. */
  held: boolean;
  /** Stored proposals for the source that leave its text to the parts and wait for no commit. */
  ended: StoredDocumentProposal[];
}

/**
 * The splits a commit undid, among those with a pending part. `entries` holds the store's records
 * and every pending proposal's bytes, as the view's base would set them.
 */
export async function undoneSplits(input: {
  storage: KnowledgeStoreStorage;
  checkoutRoot: string;
  head: string;
  entries: ReadonlyMap<string, Uint8Array | null>;
  proposals: readonly StoredDocumentProposal[];
  pending: readonly StoredDocumentProposal[];
}): Promise<UndoneSplits> {
  const created = new Map(
    input.pending
      .filter((proposal) => proposal.baseHash === null && proposal.contentHash !== null)
      .map((proposal) => [proposal.path, proposal]),
  );
  if (created.size === 0) return NONE;
  const splits = [...input.entries].flatMap(([path, bytes]) => {
    if (bytes === null || !path.startsWith(NORMALIZATION_RECORD_ROOT)) return [];
    const split = documentNormalizationSplit(textOf(bytes)!);
    return split?.partPaths.some((part) => created.has(part)) === true ? [split] : [];
  });
  if (splits.length === 0) return NONE;
  const committed = await committedFiles(input.checkoutRoot, input.head, [
    ...new Set(splits.map((split) => split.sourcePath)),
  ]);
  const sources = new Map<DocumentNormalizationSplit, SplitSource>();
  for (const split of splits)
    sources.set(split, await splitSource(input, split, committed.get(split.sourcePath)));
  const undone = partsOfUndoneSplits({
    splits,
    parts: new Set(created.keys()),
    held: (split) => sources.get(split)!.held,
  });
  if (undone.size === 0) return NONE;
  const parts = [...undone].map((path) => created.get(path)!);
  const checkout = checkoutDigest(input.checkoutRoot);
  const ended = splits.flatMap((split) => {
    const source = sources.get(split)!;
    return source.held ? [] : [{ split, proposals: source.ended }];
  });
  // Another checkout's proposal for a source may still be waiting there, and needs every part.
  const neededElsewhere = new Set(
    ended
      .filter(({ proposals }) => proposals.some((source) => source.checkoutDigest !== checkout))
      .flatMap(({ split }) => split.partPaths),
  );
  const withdrawable = [...ended.flatMap(({ proposals }) => proposals), ...parts].filter(
    (proposal) => proposal.checkoutDigest === checkout && !neededElsewhere.has(proposal.path),
  );
  return { parts, withdrawable: [...new Set(withdrawable)] };
}

/**
 * How `split` stands at its source. It is undone only on evidence: the text there leaves nothing to
 * the parts, that text does not come from the split itself, and no commit of any branch took the
 * split.
 */
async function splitSource(
  input: Parameters<typeof undoneSplits>[0],
  split: DocumentNormalizationSplit,
  committed: Uint8Array | undefined,
): Promise<SplitSource> {
  const held: SplitSource = { held: true, ended: [] };
  const waiting = input.entries.get(split.sourcePath);
  const bytes = (waiting === undefined ? committed : waiting) ?? null;
  if (splitHeldBy(split, textOf(bytes))) return held;
  const stored = input.proposals.filter((proposal) => proposal.path === split.sourcePath);
  // Nothing in the store tells why a source is gone.
  if (bytes === null && stored.length === 0) return held;
  const ended: StoredDocumentProposal[] = [];
  for (const proposal of stored) {
    if (input.pending.includes(proposal)) continue;
    const content = await readDocumentProposalContent(input.storage, proposal);
    if (splitHeldBy(split, textOf(content))) ended.push(proposal);
  }
  // The waiting text may be the split's own, edited since: only an ended proposal of the split
  // shows that this one was made of a later source.
  if (waiting !== undefined && ended.length === 0) return held;
  // The source may stand elsewhere, moved by the commit that took the split.
  if (
    bytes === null &&
    (await committedMention(input.checkoutRoot, input.head, splitPartNames(split)))
  )
    return held;
  // A commit that took the split left the source's old text to the parts, whatever came after it.
  const madeOf = new Set([split.sourceContentHash, ...ended.map((proposal) => proposal.baseHash)]);
  const tookIt = (version: Uint8Array | null) => splitHeldBy(split, textOf(version));
  const taken = await committedVersion(
    input.checkoutRoot,
    input.head,
    split.sourcePath,
    tookIt,
    (version) => version !== null && madeOf.has(sha256(version)),
  );
  if (taken !== "none") return held;
  const view = await viewBranch(input.checkoutRoot);
  // Without the view's branch by name, its copy of the split cannot be told from one somebody took.
  if (view === "delegation_unreadable") return held;
  // A pull request may have taken it and wait for its merge, which can still bring the index here.
  const takenElsewhere = await unmergedVersion(
    input.checkoutRoot,
    input.head,
    view.branch,
    split.sourcePath,
    tookIt,
  );
  return takenElsewhere === "none" ? { held: false, ended } : held;
}

/**
 * The branch the view's own base is kept on, `null` without a delegation. It holds every waiting
 * split, so it shows nothing about who took one. Continuity reports a delegation that cannot be read.
 */
const viewBranch = (
  checkoutRoot: string,
): Promise<{ branch: string | null } | "delegation_unreadable"> =>
  loadConvergenceDelegation(checkoutRoot).then(
    (loaded) => ({ branch: loaded?.delegation.integrationTarget.ref ?? null }),
    () => "delegation_unreadable" as const,
  );

/**
 * Withdraws undone splits from the store, so a new split of the source can take their paths and a
 * revert of the commit offers no source whose parts are gone. The sources' proposals come first, so
 * a withdrawal cut short between versions never leaves one without its parts. Returns whether
 * anything was withdrawn; a proposal another writer changed since it was read is decided again by
 * the next sync.
 */
export async function withdrawUndoneSplits(
  storage: KnowledgeStoreStorage,
  withdrawable: readonly StoredDocumentProposal[],
): Promise<boolean> {
  let withdrawn = false;
  for (let start = 0; start < withdrawable.length; start += MAXIMUM_CHANGES_PER_VERSION) {
    const batch = withdrawable.slice(start, start + MAXIMUM_CHANGES_PER_VERSION);
    const held = new Map(batch.map((proposal) => [proposal.itemId, proposal.itemContentHash]));
    const ends = batch.map((proposal) => endDocumentProposal(storage, proposal, "split_undone"));
    const baseVersion = readKnowledgeStore(storage).version;
    try {
      const decision = await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(canonicalJson({ baseVersion, undoneSplits: [...held] })).slice(7, 31)}`,
          origin: "lervo",
          baseVersion,
          afterRequestIds: [],
          changes: ends.map(({ change }) => change),
        },
        contents: new Map(),
        writer: "local",
        withVersion: () => ends.flatMap(({ events }) => events),
        whileItemsHold: held,
      });
      if (decision.outcome !== "publish") return withdrawn;
      withdrawn = true;
    } catch (error) {
      if (!(error instanceof KnowledgeStoreError) || error.code !== "knowledge_write_raced")
        throw error;
      return withdrawn;
    }
  }
  return withdrawn;
}
