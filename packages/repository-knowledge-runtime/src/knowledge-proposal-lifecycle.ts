// What happens to a stored document proposal after harvest stores it (ADR-0687, delivery.md
// "Proposals for repository documents"): it is offered to a session whose staged change includes
// its document, applied by a commit, declined with a reason, or aged after 7 days unapplied. Each
// step is one `knowledge.proposal.recorded` event; applying and declining also remove the item in
// the same version, so a settled proposal is no longer pending anywhere.
import { inOneOrder } from "@lervo/name-order-contract";
import { canonicalJson, sha256, type KnowledgeStoreLedger } from "@lervo/repository-knowledge";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import {
  DOCUMENT_PROPOSAL_EVENT,
  declinedDocumentProposalIdentity,
  documentProposalDeclined,
  documentProposalEventId,
  documentProposalPending,
  readDocumentProposals,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import {
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
  writeKnowledge,
} from "./knowledge-store.js";
import { storedProposalBaseRef } from "./document-proposal-base.js";
import { knowledgeStoreEventId } from "./knowledge-store-event-identity.js";
import { KnowledgeStoreError } from "./knowledge-store-writability.js";
import { committedFiles, revision } from "./knowledge-store-view-git.js";
import { isKnowledgeSetupPath, uncommittedKnowledgeSetup } from "./uncommitted-knowledge-setup.js";

/** A proposal left unapplied this long raises `knowledge_proposal_aged` (delivery.md). */
export const KNOWLEDGE_PROPOSAL_AGE_DAYS = 7;
const KNOWLEDGE_PROPOSAL_AGE_MS = KNOWLEDGE_PROPOSAL_AGE_DAYS * 24 * 60 * 60_000;

export type DocumentProposalDeclineReason = "out_of_scope" | "incorrect" | "superseded";

/** A proposal with the time the store published its current content. */
export interface TimedDocumentProposal extends StoredDocumentProposal {
  storedAt: string;
  proposalId: string;
}

/** Whether the store already holds the proposal event recorded for `identity`. */
function eventRecorded(storage: KnowledgeStoreStorage, identity: unknown): boolean {
  return storage.events.get(knowledgeStoreEventId(DOCUMENT_PROPOSAL_EVENT, identity)) !== null;
}

/** When the store published the item's current content. */
function storedAt(ledger: KnowledgeStoreLedger, itemId: string): string {
  const version = ledger.history.get(itemId)?.at(-1)?.version;
  return (
    ledger.versions.find((entry) => entry.version === version)?.publishedAt ??
    new Date(0).toISOString()
  );
}

/** The bytes `paths` hold at `ref`; an absent path, or a ref that names no commit, is missing. */
export async function committedDocuments(
  checkoutRoot: string,
  paths: readonly string[],
  ref = "HEAD",
): Promise<Map<string, Buffer>> {
  const commit = await revision(checkoutRoot, ref);
  return commit === null ? new Map() : committedFiles(checkoutRoot, commit, [...new Set(paths)]);
}

/** A proposal as the checkout it was read in stands to it. */
export interface InspectedDocumentProposal extends TimedDocumentProposal {
  /** The bytes the base branch holds now are the proposal's base. */
  pending: boolean;
  /** The hash of those bytes; null where there is no file. */
  currentHash: string | null;
  /** They are the working tree's: a file of a Lervo setup nobody committed (ADR-0987). */
  uncommitted: boolean;
}

/**
 * The uncommitted Lervo setup that proposals for `paths`, absent at `ref`, are judged against, as
 * the view that wrote them read it. Empty when none of them can be a setup file.
 */
async function uncommittedSetupOf(
  checkoutRoot: string,
  ref: string,
  paths: readonly string[],
): Promise<ReadonlyMap<string, Uint8Array>> {
  if (!paths.some(isKnowledgeSetupPath)) return new Map();
  const commit = await revision(checkoutRoot, ref);
  if (commit === null) return new Map();
  return (await uncommittedKnowledgeSetup(checkoutRoot, commit)) ?? new Map();
}

/**
 * Every proposal the store holds, with whether it is pending in the checkout at `checkoutRoot`:
 * its base branch's bytes are the proposal's base. Where nobody committed the Lervo setup, a setup
 * file's bytes are the working tree's.
 */
export async function inspectDocumentProposals(
  storage: KnowledgeStoreStorage,
  checkoutRoot: string,
): Promise<{
  baseRef: string;
  proposals: InspectedDocumentProposal[];
}> {
  const ledger = readKnowledgeStore(storage);
  const proposals = await readDocumentProposals(storage, ledger);
  // A repository whose store moved from its own unpushed branch lands proposals there; any other
  // lands them only once origin holds them, so an unpushed commit settles nothing.
  const baseRef = await storedProposalBaseRef(checkoutRoot, storage);
  const committed = await committedDocuments(
    checkoutRoot,
    proposals.map((proposal) => proposal.path),
    baseRef,
  );
  const setup = await uncommittedSetupOf(
    checkoutRoot,
    baseRef,
    proposals.map(({ path }) => path).filter((path) => !committed.has(path)),
  );
  return {
    baseRef,
    proposals: proposals.map((proposal) => {
      const bytes = committed.get(proposal.path) ?? setup.get(proposal.path);
      const currentHash = bytes === undefined ? null : sha256(bytes);
      return {
        ...proposal,
        proposalId: documentProposalEventId(proposal.itemId),
        storedAt: storedAt(ledger, proposal.itemId),
        pending: documentProposalPending(proposal, currentHash),
        currentHash,
        uncommitted: setup.has(proposal.path),
      };
    }),
  };
}

/** The event's `kind`: the latest writer whose change the proposal holds. */
function eventKind(proposal: StoredDocumentProposal): string {
  return proposal.kinds.at(-1) ?? "freshness";
}

function payload(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  fields: Record<string, unknown>,
) {
  return {
    projectId: storage.manifest.projectId,
    proposalId: documentProposalEventId(proposal.itemId),
    documentPathDigest: sha256(proposal.path),
    kind: eventKind(proposal),
    ...fields,
  };
}

/**
 * Records that `proposal` was offered to a session, once per session and proposal content.
 * `false` when this session was already offered this content, so nothing is offered again.
 */
export function recordDocumentProposalOffered(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  sessionDigest: string,
  now: Date,
): boolean {
  const identity = { offered: proposal.itemContentHash, itemId: proposal.itemId, sessionDigest };
  if (eventRecorded(storage, identity)) return false;
  recordKnowledgeStoreEvent(
    storage,
    DOCUMENT_PROPOSAL_EVENT,
    payload(storage, proposal, {
      state: "offered",
      sessionDigest,
      occurredAt: now.toISOString(),
    }),
    identity,
  );
  return true;
}

/** Whether this session was already offered this proposal content. */
export function documentProposalOffered(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  sessionDigest: string,
): boolean {
  return eventRecorded(storage, {
    offered: proposal.itemContentHash,
    itemId: proposal.itemId,
    sessionDigest,
  });
}

const OFFER_PAGE = 256;

/**
 * The proposals whose present content no session was shown. It reads the proposal events back to the
 * oldest of them, so its cost follows what still waits, not the store's history.
 */
export function unshownDocumentProposals<
  T extends Pick<TimedDocumentProposal, "proposalId" | "storedAt">,
>(storage: Pick<KnowledgeStoreStorage, "events">, proposals: readonly T[]): T[] {
  const unshown = new Map(proposals.map((proposal) => [proposal.proposalId, proposal]));
  if (unshown.size === 0) return [];
  const oldest = Math.min(...proposals.map(({ storedAt }) => Date.parse(storedAt)));
  let beforeSeq: number | undefined;
  for (;;) {
    const page = storage.events.listNewestFirst!({
      types: [DOCUMENT_PROPOSAL_EVENT],
      limit: OFFER_PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of page) {
      if (Date.parse(event.occurredAt) < oldest) return [...unshown.values()];
      const offer = event.payload as { state?: string; proposalId?: string };
      const proposal = unshown.get(offer.proposalId ?? "");
      if (
        offer.state === "offered" &&
        proposal !== undefined &&
        Date.parse(event.occurredAt) >= Date.parse(proposal.storedAt)
      )
        unshown.delete(proposal.proposalId);
    }
    if (page.length < OFFER_PAGE) return [...unshown.values()];
    beforeSeq = page.at(-1)!.seq;
  }
}

/**
 * What settling did: `settled` removed the item now; `gone` found it settled already; `replaced`
 * found newer content for the same base, which this settlement does not speak for.
 */
export type DocumentProposalSettlement = "settled" | "gone" | "replaced";

/** The proposal item's content as the store holds it now. */
function held(storage: KnowledgeStoreStorage, proposal: StoredDocumentProposal) {
  const ledger = readKnowledgeStore(storage);
  const contentHash = ledger.items.get(proposal.itemId)?.contentHash;
  return {
    ledger,
    state:
      contentHash === undefined
        ? ("gone" as const)
        : contentHash === proposal.itemContentHash
          ? ("held" as const)
          : ("replaced" as const),
  };
}

/** Removes the proposal item and records its last event in the same version. */
async function settle(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  fields: Record<string, unknown>,
  now: Date,
  identity?: unknown,
): Promise<DocumentProposalSettlement> {
  const before = held(storage, proposal);
  if (before.state !== "held") return before.state;
  // The request names the version that stored this content: a proposal stored again with the same
  // content after an earlier settlement is a new item, and must not read as that request applied
  // (kpr_e388793d, declined at 09:27Z on 2026-12-06 and stored again at 09:37Z, stayed pending).
  const storedIn = before.ledger.history.get(proposal.itemId)?.at(-1)?.version ?? null;
  const request = canonicalJson({ settle: proposal.itemContentHash, storedIn, ...fields });
  let outcome: string;
  try {
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(request).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: before.ledger.version,
        afterRequestIds: [],
        changes: [{ itemId: proposal.itemId, kind: "document_proposal", contentHash: null }],
      },
      contents: new Map(),
      writer: "local",
      now,
      withVersion: () => [
        { type: DOCUMENT_PROPOSAL_EVENT, payload: payload(storage, proposal, fields), identity },
      ],
      // Another writer, such as harvest in the knowledge service, may settle or replace the item
      // between the read above and the lock; removing newer content would settle what nobody read.
      whileItemsHold: new Map([[proposal.itemId, proposal.itemContentHash]]),
    });
    if (decision.outcome === "publish") return "settled";
    outcome =
      decision.outcome === "rejected" ? `rejected, ${decision.failureCode}` : decision.outcome;
  } catch (error) {
    if (!(error instanceof KnowledgeStoreError && error.code === "knowledge_write_raced"))
      throw error;
    const after = held(storage, proposal);
    if (after.state !== "held") return after.state;
    outcome = error.code;
  }
  // The store held this content under the lock and published nothing: the proposal was not
  // settled, and saying it was would hide that (pli_e5069900).
  throw new Error(`The proposal ${proposal.itemId} was not settled (${outcome}).`);
}

/** A commit applied the proposal: the item goes, with `applied` and the commit, in one version. */
export function settleAppliedDocumentProposal(
  storage: KnowledgeStoreStorage,
  input: { proposal: StoredDocumentProposal; sessionDigest: string; commitSha: string; now: Date },
): Promise<DocumentProposalSettlement> {
  return settle(
    storage,
    input.proposal,
    { state: "applied", sessionDigest: input.sessionDigest, commitSha: input.commitSha },
    input.now,
  );
}

/** The session declined the proposal: the item goes, with `declined` and its reason. */
export function declineDocumentProposal(
  storage: KnowledgeStoreStorage,
  input: {
    proposal: StoredDocumentProposal;
    sessionDigest: string;
    reasonCode: DocumentProposalDeclineReason;
    now: Date;
  },
): Promise<DocumentProposalSettlement> {
  const { itemId, contentHash } = input.proposal;
  // Writers ask this identity before storing these bytes for this base again. A second decline
  // of them, possible only through a writer that did not ask, keeps the default identity.
  const declined = declinedDocumentProposalIdentity(itemId, contentHash);
  return settle(
    storage,
    input.proposal,
    { state: "declined", sessionDigest: input.sessionDigest, reasonCode: input.reasonCode },
    input.now,
    documentProposalDeclined(storage, itemId, contentHash) ? undefined : declined,
  );
}

/** Pending proposals stored at least 7 days ago, oldest first. */
export function agedDocumentProposals<T extends { pending: boolean; storedAt: string }>(
  proposals: readonly T[],
  now: Date,
): T[] {
  return proposals
    .filter(
      (proposal) =>
        proposal.pending &&
        now.getTime() - Date.parse(proposal.storedAt) >= KNOWLEDGE_PROPOSAL_AGE_MS,
    )
    .sort((left, right) => inOneOrder(left.storedAt, right.storedAt));
}

/**
 * Records `aged` once for each pending proposal content left unapplied for 7 days in the checkout
 * at `checkoutRoot`; returns how many it recorded now.
 */
export async function recordAgedDocumentProposals(
  storage: KnowledgeStoreStorage,
  checkoutRoot: string,
  now: Date,
): Promise<number> {
  // The ledger alone says whether any proposal is old enough; only then are contents and Git read.
  const ledger = readKnowledgeStore(storage);
  const due = [...ledger.items.values()].some(
    (item) =>
      item.kind === "document_proposal" &&
      now.getTime() - Date.parse(storedAt(ledger, item.itemId)) >= KNOWLEDGE_PROPOSAL_AGE_MS,
  );
  if (!due) return 0;
  const { proposals } = await inspectDocumentProposals(storage, checkoutRoot);
  let recorded = 0;
  for (const proposal of agedDocumentProposals(proposals, now)) {
    const identity = { aged: proposal.itemContentHash, itemId: proposal.itemId };
    if (eventRecorded(storage, identity)) continue;
    recordKnowledgeStoreEvent(
      storage,
      DOCUMENT_PROPOSAL_EVENT,
      payload(storage, proposal, { state: "aged", occurredAt: now.toISOString() }),
      identity,
    );
    recorded += 1;
  }
  return recorded;
}
