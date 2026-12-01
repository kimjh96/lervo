// Freshness as an authority-aware writer (ADR-0687, rollout step 4). While the repository holds its
// knowledge, Lervo applies a verified freshness edit itself. Once the store holds it, Lervo never
// writes repository bytes on its own: the verified edit is stored as a document proposal, in the
// shape every proposal writer shares, on the document's committed bytes. When convergence already
// proposed a change to those bytes, the edit is applied on top of that proposal, so neither writer
// loses the other's change. A checkout whose event writer cannot write the store leaves the
// candidate verified, and a later cycle stores it after the upgrade.
import { realpath } from "node:fs/promises";

import {
  applyDocumentFreshnessHunks,
  canonicalJson,
  locateDocumentFreshnessHunks,
  sha256,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import type { FreshnessStorage } from "./freshness-document-io.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import {
  checkoutDigest,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposalContent,
  readDocumentProposals,
  type DocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { committedFiles } from "./knowledge-store-view-git.js";
import { assertNotKnowledgeStoreView } from "./knowledge-store-view-location.js";
import { knowledgeOwnerWriteRoute, withKnowledgeStoreAt } from "./knowledge-write-route.js";

/**
 * The edit's bytes over `base`: each pending hunk's exact source text, found once in `base` and
 * replaced. `null` when a hunk's text is not in `base` exactly once, such as an edit assessed on
 * uncommitted bytes.
 */
function editOver(
  base: Uint8Array,
  source: Uint8Array,
  candidate: DocumentFreshnessCandidateV1,
): Uint8Array | null {
  const pending = new Set(candidate.pendingHunkIds);
  const hunks = candidate.hunks.filter((hunk) => pending.size === 0 || pending.has(hunk.hunkId));
  if (hunks.length === 0) return null;
  const befores = hunks.map((hunk) =>
    Buffer.from(source.subarray(hunk.range.startByte, hunk.range.endByte)).toString("utf8"),
  );
  const located = locateDocumentFreshnessHunks(base, befores);
  if (located.status !== "located") return null;
  return applyDocumentFreshnessHunks(
    base,
    hunks.map((hunk, index) => ({ range: located.ranges[index]!, replacement: hunk.replacement })),
  );
}

async function storeFreshnessProposal(
  storage: KnowledgeStoreStorage,
  input: {
    root: string;
    candidate: DocumentFreshnessCandidateV1;
    source: Uint8Array;
    now: Date;
  },
): Promise<"stored" | "held" | "unplaced"> {
  const path = input.candidate.documentPath;
  const committed = (await committedFiles(input.root, "HEAD", [path])).get(path) ?? null;
  const baseHash = committed === null ? null : sha256(committed);
  const itemId = documentProposalItemId(path, baseHash);
  const ledger = readKnowledgeStore(storage);
  const previous = (await readDocumentProposals(storage, ledger)).find(
    (proposal) => proposal.itemId === itemId,
  );
  const over =
    previous === undefined ? committed : await readDocumentProposalContent(storage, previous);
  const content = over === null ? null : editOver(over, input.source, input.candidate);
  if (content === null) return "unplaced";
  const proposal: DocumentProposal = {
    schemaVersion: 1,
    path,
    baseHash,
    contentHash: sha256(content),
    checkoutDigest: checkoutDigest(await realpath(input.root)),
    kinds: [...new Set([...(previous?.kinds ?? []), "freshness" as const])],
  };
  for (const document of [committed, content])
    if (document !== null) await storage.artifacts.put(document);
  const encoded = encodeDocumentProposal(proposal);
  const contentHash = sha256(encoded);
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ freshness: input.candidate.candidateId, contentHash })).slice(7, 31)}`,
      origin: "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [{ itemId, kind: "document_proposal", contentHash }],
    },
    contents: new Map([[contentHash, encoded]]),
    writer: "local",
    now: input.now,
    withVersion: () => [
      {
        type: "knowledge.proposal.recorded",
        payload: {
          projectId: storage.manifest.projectId,
          proposalId: documentProposalEventId(itemId),
          documentPathDigest: sha256(path),
          kind: "freshness",
          state: "stored",
        },
      },
    ],
  });
  if (decision.outcome !== "rejected") return "stored";
  // Only a write that lost a race is tried again; any other refusal is a failure to report.
  if (decision.failureCode === "base_superseded") return "held";
  throw new Error(`The freshness proposal was refused (${decision.failureCode}).`);
}

/**
 * Routes a verified candidate. `null` means the repository holds the knowledge and the caller
 * applies it as before; otherwise the candidate as it is after routing.
 */
export async function routeVerifiedFreshness(
  context: { storage: FreshnessStorage; now(): Date },
  candidate: DocumentFreshnessCandidateV1,
): Promise<DocumentFreshnessCandidateV1 | null> {
  const root = context.storage.paths.repositoryRoot;
  await assertNotKnowledgeStoreView(root, "Freshness");
  const routed = await withKnowledgeStoreAt(root, async (storage) => {
    const route = knowledgeOwnerWriteRoute(storage);
    if (route.route !== "store") return route.route;
    // An archive moves a document and rewrites its inbound links; it stays a suggestion here.
    if (candidate.operation !== "edit" || candidate.beforeBytesRef === null) return "unplaced";
    const source = await context.storage.artifacts.get(candidate.beforeBytesRef);
    return storeFreshnessProposal(storage, { root, candidate, source, now: context.now() });
  });
  if (routed === "repository") return null;
  // Held, or raced: the candidate stays verified and is routed again next cycle.
  if (routed === "held") return candidate;
  // Stored, or an edit that does not apply to the committed bytes: either way a suggestion now.
  const suggested: DocumentFreshnessCandidateV1 = {
    ...candidate,
    state: "suggested",
    updatedAt: context.now().toISOString(),
  };
  await writeFreshnessCandidate(root, suggested);
  return suggested;
}
