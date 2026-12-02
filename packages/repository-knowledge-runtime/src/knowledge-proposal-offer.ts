// Offering stored document proposals to the session whose change touches their documents
// (delivery.md "Proposals for repository documents"). The commit gate and Stop read the paths the
// checkout changes against its HEAD and offer each proposal still pending there once per session,
// merged three ways with the checkout's bytes. The agent applies one as its own commit with
// `lervo knowledge proposals apply` or declines it (knowledge-proposal-resolution.ts).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  knowledgeFrozenListPaths,
  sha256,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  documentProposalEventId,
  documentProposalPending,
  readDocumentProposalContent,
  readDocumentProposals,
  type DocumentProposalKind,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { checkoutChangedPaths, mergeThreeWay, workingFiles } from "./knowledge-proposal-git.js";
import {
  readKnowledgeProposalOffers,
  writeKnowledgeProposalOffers,
} from "./knowledge-proposal-offer-state.js";
import { knowledgeProposalOutcomeEvent } from "./knowledge-proposal-outcome.js";
import {
  knowledgeStoreWritable,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
} from "./knowledge-store.js";
import { committedFiles } from "./knowledge-store-view-git.js";

export const PRETTIER_IGNORE = ".prettierignore";
/** An offer names at most this many proposals; the rest are listed by `lervo knowledge proposals`. */
const MAXIMUM_OFFER_LINES = 8;

export interface KnowledgeProposalOfferLine {
  proposalId: string;
  path: string;
  kinds: DocumentProposalKind[];
  /** Whether the proposal merges with the checkout's bytes, as `apply` would merge it now. */
  merge: "clean" | "conflict";
  /**
   * The frozen-list lines applying it deletes, read from the checkout's `.prettierignore` now: a
   * line the change already deleted counts as removed and is not named.
   */
  frozenListRemovals: string[];
}

export interface KnowledgeProposalOfferResult {
  offers: KnowledgeProposalOfferLine[];
  /** The text the hook gives the agent, or `null` when nothing is offered. */
  text: string | null;
  /**
   * Records `offered` for each proposal the text names, once the caller holds it, into `storage`
   * (by default the store the offer read, while still open).
   */
  record: (storage?: KnowledgeStoreStorage) => Promise<void>;
}

export interface PendingProposal {
  proposal: StoredDocumentProposal;
  base: Uint8Array | null;
}

/** The proposals at `paths` still pending in the checkout: its HEAD bytes are their base. */
export async function pendingAt(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  root: string,
  paths: ReadonlySet<string> | null,
): Promise<PendingProposal[]> {
  const proposals = (await readDocumentProposals(storage, ledger)).filter(
    (proposal) => paths === null || paths.has(proposal.path),
  );
  if (proposals.length === 0) return [];
  const committed = await committedFiles(root, "HEAD", [
    ...new Set(proposals.map((proposal) => proposal.path)),
  ]);
  return proposals.flatMap((proposal) => {
    const base = committed.get(proposal.path) ?? null;
    return documentProposalPending(proposal, base === null ? null : sha256(base))
      ? [{ proposal, base }]
      : [];
  });
}

/** The paths the checkout's `.prettierignore` frozen list names now; none without a block. */
export async function frozenListNow(
  root: string,
): Promise<{ text: string | null; paths: Set<string> }> {
  const bytes = (await workingFiles(root, [PRETTIER_IGNORE])).get(PRETTIER_IGNORE);
  const text = bytes === undefined ? null : bytes.toString("utf8");
  return { text, paths: new Set(text === null ? [] : (knowledgeFrozenListPaths(text) ?? [])) };
}

function storeAuthority(storage: KnowledgeStoreStorage, ledger: KnowledgeStoreLedger): boolean {
  return knowledgeAuthority(ledger, storage.manifest.projectId) === "store";
}

/** The offer text: each proposal with its merge, frozen-list line, and the two commands. */
export function formatKnowledgeProposalOffer(lines: readonly KnowledgeProposalOfferLine[]): string {
  const shown = lines.slice(0, MAXIMUM_OFFER_LINES).map((line) => {
    const merge =
      line.merge === "clean"
        ? "merges cleanly with your change"
        : "conflicts with your change; apply refuses, so merge it by hand or decline it";
    const frozen = line.frozenListRemovals.map(
      (path) => `; apply also deletes \`/${path}\` from the .prettierignore frozen list`,
    );
    return `- ${line.path} (${line.kinds.join(", ")}, ${line.proposalId}): ${merge}${frozen.join("")}.`;
  });
  const more = lines.length - shown.length;
  return [
    `Lervo stores ${lines.length} proposal${lines.length === 1 ? "" : "s"} for documents this change touches. Apply each as its own commit in this pull request with \`lervo knowledge proposals apply <id>\`, then commit it; or decline it with \`lervo knowledge proposals decline <id> --reason out_of_scope|incorrect|superseded\`.`,
    ...shown,
    ...(more > 0 ? [`${more} more: \`lervo knowledge proposals\`.`] : []),
  ].join("\n");
}

/**
 * Prepares the offer of each proposal pending at a path the checkout changes, once per session
 * and proposal content. A proposal the change already holds is not offered. Nothing is recorded
 * until the caller, holding the text, calls `record`: an offer that never reached the agent is
 * never `offered`.
 */
export async function offerKnowledgeProposals(input: {
  storage: KnowledgeStoreStorage;
  root: string;
  sessionDigest: string;
  now: Date;
  /** The paths to offer for; the checkout's changes against HEAD by default. */
  paths?: readonly string[];
}): Promise<KnowledgeProposalOfferResult> {
  const { storage, root } = input;
  const nothing = { offers: [], text: null, record: async () => undefined };
  const ledger = readKnowledgeStore(storage);
  if (!storeAuthority(storage, ledger)) return nothing;
  const paths = new Set(input.paths ?? (await checkoutChangedPaths(root)));
  if (paths.size === 0) return nothing;
  const pending = await pendingAt(storage, ledger, root, paths);
  if (pending.length === 0) return nothing;
  const offers = await readKnowledgeProposalOffers(root);
  const working = await workingFiles(
    root,
    pending.map(({ proposal }) => proposal.path),
  );
  const frozen = await frozenListNow(root);
  const lines: KnowledgeProposalOfferLine[] = [];
  const offered: StoredDocumentProposal[] = [];
  for (const { proposal, base } of pending) {
    const prior = offers[proposal.itemId];
    if (
      prior?.sessionDigest === input.sessionDigest &&
      prior.itemContentHash === proposal.itemContentHash
    )
      continue;
    const ours = working.get(proposal.path) ?? null;
    const oursHash = ours === null ? null : sha256(ours);
    if (oursHash === proposal.contentHash || (oursHash !== null && oursHash === prior?.appliedHash))
      continue;
    const theirs = await readDocumentProposalContent(storage, proposal);
    const merge = await mergeThreeWay(root, { base, ours, theirs });
    lines.push({
      proposalId: documentProposalEventId(proposal.itemId),
      path: proposal.path,
      kinds: proposal.kinds,
      merge: merge.status,
      frozenListRemovals: frozen.paths.has(proposal.path) ? [proposal.path] : [],
    });
    offered.push(proposal);
  }
  if (lines.length === 0) return nothing;
  const record = async (target: KnowledgeStoreStorage = storage) => {
    const current = await readKnowledgeProposalOffers(root);
    for (const proposal of offered) {
      current[proposal.itemId] = {
        itemContentHash: proposal.itemContentHash,
        sessionDigest: input.sessionDigest,
        offeredAt: input.now.toISOString(),
        appliedHash: null,
      };
      if (!knowledgeStoreWritable(target)) continue;
      const event = knowledgeProposalOutcomeEvent(target, proposal, {
        state: "offered",
        sessionDigest: input.sessionDigest,
      });
      recordKnowledgeStoreEvent(
        target,
        "knowledge.proposal.recorded",
        { ...event.payload, occurredAt: input.now.toISOString() },
        { ...event.payload, itemContentHash: proposal.itemContentHash },
      );
    }
    await writeKnowledgeProposalOffers(root, current, new Set(ledger.items.keys()));
  };
  return { offers: lines, text: formatKnowledgeProposalOffer(lines), record };
}

/** Every proposal pending in the checkout, as an offer would name it, without recording one. */
export async function listKnowledgeProposals(input: {
  storage: KnowledgeStoreStorage;
  root: string;
}): Promise<KnowledgeProposalOfferLine[]> {
  const ledger = readKnowledgeStore(input.storage);
  if (!storeAuthority(input.storage, ledger)) return [];
  const pending = await pendingAt(input.storage, ledger, input.root, null);
  const working = await workingFiles(
    input.root,
    pending.map(({ proposal }) => proposal.path),
  );
  const frozen = await frozenListNow(input.root);
  const lines: KnowledgeProposalOfferLine[] = [];
  for (const { proposal, base } of pending) {
    const theirs = await readDocumentProposalContent(input.storage, proposal);
    const ours = working.get(proposal.path) ?? null;
    lines.push({
      proposalId: documentProposalEventId(proposal.itemId),
      path: proposal.path,
      kinds: proposal.kinds,
      merge: (await mergeThreeWay(input.root, { base, ours, theirs })).status,
      frozenListRemovals: frozen.paths.has(proposal.path) ? [proposal.path] : [],
    });
  }
  return lines;
}
