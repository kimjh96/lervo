// Document proposals the base branch overtook (ADR-1181): it holds other bytes than the proposal
// was made for, so no session is offered it. Each is compared with what stands now, and either ends
// with its reason or goes on in a proposal for the newer bytes. Nothing here writes a checkout.
import { posix } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { headerRelationsHeld, knowledgeStoreRequestId, sha256 } from "@lervo/repository-knowledge";
import type { DocumentProposalEndReason } from "@lervo/schemas";

import { mergeThreeWays } from "./document-three-way-merge.js";
import { endDocumentProposal } from "./knowledge-proposal-end.js";
import {
  committedDocuments,
  inspectDocumentProposals,
  type InspectedDocumentProposal,
} from "./knowledge-proposal-lifecycle.js";
import {
  DOCUMENT_PROPOSAL_EVENT,
  checkoutDigest,
  documentProposalDeclined,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposalContent,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { pathsChangedSince } from "./knowledge-store-view-git.js";
import { documentProposalEndWritable, KnowledgeStoreError } from "./knowledge-store-writability.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

/**
 * How long a document's newest change waits first. A gate settles what a commit brought as
 * `applied`, with its commit and session, at the next prompt or commit; and a document that changes
 * several times in a day then has its proposal carried once.
 */
export const OVERTAKEN_PROPOSAL_REST_MS = 24 * 60 * 60_000;
/** The proposals judged in one turn; each may start one `git merge-file`. */
export const MAXIMUM_OVERTAKEN_PER_TURN = 20;

export interface OvertakenProposalReview {
  ended: number;
  carried: number;
  /** What kept a proposal from being judged; it stays held and is judged again. */
  failures: unknown[];
}

/** What stands now for a document: the base branch's bytes, or a proposal waiting on them. */
interface Standing {
  current: Uint8Array | null;
  waiting: StoredDocumentProposal | undefined;
  bytes: Uint8Array | null;
}

type Judgment =
  | { reason: Extract<DocumentProposalEndReason, "already_held" | "conflicts" | "declined_before"> }
  | { reason: "carried"; bytes: Uint8Array | null };

const textOf = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array());
const hashOf = (bytes: Uint8Array | null) => (bytes === null ? null : sha256(bytes));

/** The proposal's own change, compared with what stands now. */
async function judge(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  standing: Standing,
): Promise<Judgment> {
  const base = await readDocumentProposalContent(storage, { contentHash: proposal.baseHash });
  const proposed = await readDocumentProposalContent(storage, proposal);
  const merge = await mergeThreeWays(base, standing.bytes, proposed);
  if (merge.status === "conflict") {
    const held =
      base !== null &&
      proposed !== null &&
      standing.current !== null &&
      headerRelationsHeld({
        path: proposal.path,
        base: textOf(base),
        proposed: textOf(proposed),
        current: textOf(standing.current),
      });
    return { reason: held ? "already_held" : "conflicts" };
  }
  const mergedHash = hashOf(merge.bytes);
  if (mergedHash === hashOf(standing.current)) return { reason: "already_held" };
  const next = documentProposalItemId(proposal.path, hashOf(standing.current));
  if (documentProposalDeclined(storage, next, mergedHash)) return { reason: "declined_before" };
  return { reason: "carried", bytes: merge.bytes };
}

/**
 * Whether the proposal's text names a document that itself waits to be made, as the source of a
 * split names its parts. The two end together, where the view's base is built
 * (`knowledge-store-view-split-parts.ts`), which reads the source's proposal to tell; ending it here
 * would leave the parts as copies of its text.
 */
async function leansOnWaitingDocument(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  created: ReadonlySet<string>,
): Promise<boolean> {
  if (created.size === 0) return false;
  const content = textOf(await readDocumentProposalContent(storage, proposal));
  return [...created].some((path) => content.includes(posix.basename(path)));
}

/** Ends `proposal` as judged, and stores what it carries on, in one version. */
async function settleOvertaken(
  storage: KnowledgeStoreStorage,
  proposal: InspectedDocumentProposal,
  standing: Standing,
  judgment: Judgment,
  now: Date,
): Promise<StoredDocumentProposal | null> {
  const carried = judgment.reason === "carried" ? judgment : null;
  const baseHash = hashOf(standing.current);
  const next = documentProposalItemId(proposal.path, baseHash);
  const end = endDocumentProposal(
    storage,
    proposal,
    judgment.reason,
    carried === null ? undefined : next,
  );
  const stored =
    carried === null
      ? null
      : {
          schemaVersion: 1 as const,
          path: proposal.path,
          baseHash,
          contentHash: hashOf(carried.bytes),
          checkoutDigest: proposal.checkoutDigest,
          kinds: [...new Set([...(standing.waiting?.kinds ?? []), ...proposal.kinds])],
        };
  const encoded = stored === null ? null : encodeDocumentProposal(stored);
  // What stands already holds all of it, as another overtaken proposal carried it there.
  const unchanged =
    encoded !== null && standing.waiting?.itemContentHash === sha256(encoded) ? encoded : null;
  const written = unchanged === null ? encoded : null;
  if (written !== null)
    for (const bytes of [standing.current, carried!.bytes])
      if (bytes !== null) await storage.artifacts.put(bytes);
  const ledger = readKnowledgeStore(storage);
  await writeKnowledge(storage, {
    request: {
      requestId: knowledgeStoreRequestId({
        overtaken: proposal.itemContentHash,
        baseVersion: ledger.version,
      }),
      origin: "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [
        end.change,
        ...(written === null
          ? []
          : [
              {
                itemId: next,
                kind: "document_proposal" as const,
                contentHash: sha256(written),
              },
            ]),
      ],
    },
    contents: written === null ? new Map() : new Map([[sha256(written), written]]),
    writer: "local",
    now,
    withVersion: () => [
      ...end.events,
      ...(written === null
        ? []
        : [
            {
              type: DOCUMENT_PROPOSAL_EVENT,
              payload: {
                projectId: storage.manifest.projectId,
                proposalId: documentProposalEventId(next),
                documentPathDigest: sha256(proposal.path),
                kind: proposal.kinds.at(-1) ?? "freshness",
                state: "stored",
              },
            },
          ]),
    ],
    whileItemsHold: new Map([
      [proposal.itemId, proposal.itemContentHash],
      ...(carried === null
        ? []
        : [[next, standing.waiting?.itemContentHash ?? null] as [string, string | null]]),
    ]),
  });
  return stored === null ? null : { ...stored, itemId: next, itemContentHash: sha256(encoded!) };
}

/**
 * The proposals of this checkout that the base branch overtook and that this review may end. One
 * that deletes its document stays: an edit since then is a reason to keep the document, and its
 * other half, the document at its new path, waits on its own.
 */
export function overtakenDocumentProposals<T extends InspectedDocumentProposal>(
  proposals: readonly T[],
  checkoutRoot: string,
): T[] {
  const checkout = checkoutDigest(checkoutRoot);
  return proposals.filter(
    (proposal) =>
      !proposal.pending &&
      !proposal.uncommitted &&
      proposal.checkoutDigest === checkout &&
      proposal.contentHash !== null &&
      // The gate settles these as `applied`.
      proposal.currentHash !== proposal.contentHash,
  );
}

/**
 * Ends each overtaken proposal, oldest first, or carries it to the bytes that stand now. A proposal
 * another writer changed meanwhile is judged again by the next turn, and one that cannot be judged
 * keeps no other from it. Below event schema 35 nothing ends, because the reason could not be
 * recorded.
 */
export async function reviewOvertakenDocumentProposals(
  storage: KnowledgeStoreStorage,
  checkoutRoot: string,
  now: Date,
): Promise<OvertakenProposalReview> {
  const review: OvertakenProposalReview = { ended: 0, carried: 0, failures: [] };
  if (!documentProposalEndWritable(storage)) return review;
  const { baseRef, proposals } = await inspectDocumentProposals(storage, checkoutRoot);
  const overtaken = overtakenDocumentProposals(proposals, checkoutRoot);
  if (overtaken.length === 0) return review;
  const paths = [...new Set(overtaken.map(({ path }) => path))];
  const resting = await pathsChangedSince(
    checkoutRoot,
    baseRef,
    new Date(now.getTime() - OVERTAKEN_PROPOSAL_REST_MS),
    paths,
  );
  const pending = proposals.filter((proposal) => proposal.pending);
  const created = new Set(
    pending.filter(({ baseHash }) => baseHash === null).map((proposal) => proposal.path),
  );
  const due: InspectedDocumentProposal[] = [];
  for (const proposal of overtaken.sort((left, right) =>
    inOneOrder(left.storedAt, right.storedAt),
  )) {
    if (due.length === MAXIMUM_OVERTAKEN_PER_TURN) break;
    if (resting.has(proposal.path)) continue;
    try {
      if (!(await leansOnWaitingDocument(storage, proposal, created))) due.push(proposal);
    } catch (error) {
      review.failures.push(error);
    }
  }
  const committed = await committedDocuments(
    checkoutRoot,
    due.map(({ path }) => path),
    baseRef,
  );
  const waiting = new Map<string, StoredDocumentProposal>(
    pending.map((proposal) => [proposal.path, proposal]),
  );
  for (const proposal of due) {
    const current = committed.get(proposal.path) ?? null;
    const held = waiting.get(proposal.path);
    try {
      const standing: Standing = {
        current,
        waiting: held,
        bytes: held === undefined ? current : await readDocumentProposalContent(storage, held),
      };
      const judgment = await judge(storage, proposal, standing);
      const next = await settleOvertaken(storage, proposal, standing, judgment, now);
      if (next === null) review.ended += 1;
      else {
        review.carried += 1;
        waiting.set(proposal.path, next);
      }
    } catch (error) {
      if (!(error instanceof KnowledgeStoreError && error.code === "knowledge_write_raced"))
        review.failures.push(error);
    }
  }
  return review;
}
