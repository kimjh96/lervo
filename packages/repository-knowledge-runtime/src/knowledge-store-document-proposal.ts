// Document proposals in the knowledge store (ADR-0687, delivery.md "Proposals for repository
// documents"). Under `store` authority Lervo never writes a repository document; a verified change
// to one is stored as a proposal that the next pull request touching the document applies. Every
// writer of proposals, freshness and convergence harvest alike, stores this one shape.
import { inOneOrder } from "@lervo/name-order-contract";
import {
  canonicalJson,
  knowledgeProposalItemId,
  sha256,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { readKnowledgeContent } from "./knowledge-store.js";
import { knowledgeStoreEventId } from "./knowledge-store-event-identity.js";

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
}

export interface StoredDocumentProposal extends DocumentProposal {
  itemId: string;
  itemContentHash: string;
}

/** The event that records what became of a proposal: stored, offered, applied, declined, or ended. */
export const DOCUMENT_PROPOSAL_EVENT = "knowledge.proposal.recorded" as const;

/** The store item of the proposal for `path` at `baseHash`; one per document and base. */
export function documentProposalItemId(path: string, baseHash: string | null): string {
  return knowledgeProposalItemId(`document:${path}\0${baseHash ?? "absent"}`);
}

/** The `knowledge.proposal.recorded` identity of a proposal item: the same digest. */
export function documentProposalEventId(itemId: string): string {
  return `kpr_${itemId.slice("proposal_".length)}`;
}

/**
 * The identity of the `declined` event for the bytes `contentHash` proposed to the base the item
 * names. A decline removes only the store item, and the view that derived it keeps its bytes, so
 * each writer asks this before storing a proposal again (pli_e5069900).
 */
export function declinedDocumentProposalIdentity(itemId: string, contentHash: string | null) {
  return { declined: itemId, contentHash };
}

/** Whether a session declined these proposed bytes for this base; a new base or new bytes are new. */
export function documentProposalDeclined(
  storage: KnowledgeStoreStorage,
  itemId: string,
  contentHash: string | null,
): boolean {
  const identity = declinedDocumentProposalIdentity(itemId, contentHash);
  return storage.events.get(knowledgeStoreEventId(DOCUMENT_PROPOSAL_EVENT, identity)) !== null;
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
    !value.kinds.every((kind) => KINDS.includes(kind))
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
  return proposals.sort((left, right) => inOneOrder(left.itemId, right.itemId));
}

/**
 * A proposal is pending in a checkout while the bytes there are its base: the committed ones, or the
 * working tree's for a Lervo setup nobody committed (ADR-0987).
 */
export function documentProposalPending(
  proposal: Pick<DocumentProposal, "baseHash">,
  currentHash: string | null,
): boolean {
  return proposal.baseHash === currentHash;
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
