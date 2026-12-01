// Document proposals in the knowledge store (ADR-0687, delivery.md "Proposals for repository
// documents"). Under `store` authority Lervo never writes a repository document; a verified change
// to one is stored as a proposal that the next pull request touching the document applies. Every
// writer of proposals, freshness and convergence harvest alike, stores this one shape.
import {
  canonicalJson,
  knowledgeProposalItemId,
  sha256,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { readKnowledgeContent } from "./knowledge-store.js";

export type DocumentProposalKind = "freshness" | "normalization" | "canonicalization";

/**
 * One proposal: the document at `path` whose committed bytes hash to `baseHash` (`null`: the
 * document does not exist) becomes the bytes `contentHash` names (`null`: it is deleted). Both
 * byte strings are in the store's CAS, so the commit gate can merge the proposal with a session's
 * staged change three ways. Later changes to the same base accumulate in one proposal.
 */
export interface DocumentProposal {
  schemaVersion: 1;
  path: string;
  baseHash: string | null;
  contentHash: string | null;
  /** The checkout whose committed bytes the proposal was derived from (sha256 of its real path). */
  checkoutDigest: string;
  /** Every writer whose change the content holds, in the order they first contributed. */
  kinds: DocumentProposalKind[];
  /**
   * The `.prettierignore` frozen-list lines (migration.md "Prettier") applying this proposal must
   * delete in the same change, read from the base's block when the proposal was stored. The list
   * only shrinks, so a listed path a proposal changes leaves it. Absent on a proposal stored before
   * this field, which reads as none.
   */
  frozenListRemovals?: string[];
}

export interface StoredDocumentProposal extends DocumentProposal {
  itemId: string;
  itemContentHash: string;
}

/** The store item of the proposal for `path` at `baseHash`; one per document and base. */
export function documentProposalItemId(path: string, baseHash: string | null): string {
  return knowledgeProposalItemId(`document:${path}\0${baseHash ?? "absent"}`);
}

/** The `knowledge.proposal.recorded` identity of a proposal item: the same digest. */
export function documentProposalEventId(itemId: string): string {
  return `kpr_${itemId.slice("proposal_".length)}`;
}

export function encodeDocumentProposal(proposal: DocumentProposal): Uint8Array {
  return new TextEncoder().encode(`${canonicalJson(proposal)}\n`);
}

const HASH = /^sha256:[a-f0-9]{64}$/u;
const KINDS: readonly string[] = ["freshness", "normalization", "canonicalization"];

function parseDocumentProposal(bytes: Uint8Array): DocumentProposal | null {
  let value: Partial<DocumentProposal>;
  try {
    value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const hashOrNull = (hash: unknown) =>
    hash === null || (typeof hash === "string" && HASH.test(hash));
  if (
    value?.schemaVersion !== 1 ||
    typeof value.path !== "string" ||
    !hashOrNull(value.baseHash) ||
    !hashOrNull(value.contentHash) ||
    typeof value.checkoutDigest !== "string" ||
    !Array.isArray(value.kinds) ||
    !value.kinds.every((kind) => KINDS.includes(kind)) ||
    (value.frozenListRemovals !== undefined &&
      (!Array.isArray(value.frozenListRemovals) ||
        !value.frozenListRemovals.every((path) => typeof path === "string")))
  )
    return null;
  return value as DocumentProposal;
}

/**
 * Every proposal the store holds now. An item another shape wrote, such as a freshness candidate
 * before this release, is not a document proposal and is skipped.
 */
export async function readDocumentProposals(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
): Promise<StoredDocumentProposal[]> {
  const proposals: StoredDocumentProposal[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "document_proposal") continue;
    const proposal = parseDocumentProposal(await readKnowledgeContent(storage, item.contentHash));
    if (
      proposal !== null &&
      documentProposalItemId(proposal.path, proposal.baseHash) === item.itemId
    )
      proposals.push({ ...proposal, itemId: item.itemId, itemContentHash: item.contentHash });
  }
  return proposals.sort((left, right) => left.itemId.localeCompare(right.itemId));
}

/** A proposal is pending in a checkout while the checkout's committed bytes are its base. */
export function documentProposalPending(
  proposal: Pick<DocumentProposal, "baseHash">,
  committedHash: string | null,
): boolean {
  return proposal.baseHash === committedHash;
}

/**
 * When a proposal's current lifetime began: the first version that stored it after its last
 * removal. Later changes accumulate in the same item and never restart the wait, so its age and
 * `aged` count from here. `null` when the store does not hold it.
 */
export function documentProposalLifetime(
  ledger: Pick<KnowledgeStoreLedger, "history" | "versions">,
  itemId: string,
): { version: number; since: string } | null {
  let start: number | null = null;
  for (const entry of ledger.history.get(itemId) ?? [])
    if (entry.contentHash === null) start = null;
    else start ??= entry.version;
  const since = ledger.versions.find((entry) => entry.version === start)?.publishedAt;
  return start === null || since === undefined ? null : { version: start, since };
}

/** The bytes a proposal names, read from the store's CAS; `null` for a deletion. */
export async function readDocumentProposalContent(
  storage: KnowledgeStoreStorage,
  proposal: Pick<DocumentProposal, "contentHash">,
): Promise<Uint8Array | null> {
  return proposal.contentHash === null ? null : readKnowledgeContent(storage, proposal.contentHash);
}

/** Every document byte string the store's proposals name, so an export carries them. */
export async function documentProposalBlobHashes(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
): Promise<Set<string>> {
  const hashes = new Set<string>();
  for (const proposal of await readDocumentProposals(storage, ledger))
    for (const hash of [proposal.baseHash, proposal.contentHash])
      if (hash !== null) hashes.add(hash);
  return hashes;
}

/** The checkout digest proposals carry: the checkout's real path, hashed. */
export function checkoutDigest(checkoutRoot: string): string {
  return sha256(checkoutRoot);
}
