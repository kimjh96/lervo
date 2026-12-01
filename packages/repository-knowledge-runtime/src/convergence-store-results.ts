// Canonicalization and normalization under the store's authority (ADR-0687, the follow-up to
// rollout step 4). Once the store holds a repository's knowledge, Lervo never writes repository
// bytes on its own. A reviewed document change becomes a `document_proposal` item, which the next
// pull request that touches the document applies; a normalization record becomes the store's
// `normalization_result` item, which convergence reads to know the document is settled.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  documentNormalizationRecordPath,
  KNOWLEDGE_STORE_MIGRATION_BATCH,
  knowledgeProposalItemId,
  knowledgeStoreMigrationItemId,
  sha256,
  type DocumentNormalizationPlan,
  type KnowledgeItemKind,
  type StoredDocumentNormalizationRecord,
} from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { frozenListPathsAmong } from "./frozen-list-drops.js";
import { readKnowledgeContent, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

const RECORD_DIRECTORY = ".lervo/knowledge/document-normalizations/";

/** Where convergence keeps its results while the store holds the repository's knowledge. */
export interface ConvergenceKnowledgeStore {
  /** The store's current version; any stored result changes it. */
  version(): Promise<number>;
  /** The store's normalization records; they replace the checkout's record files. */
  normalizationRecords(): Promise<StoredDocumentNormalizationRecord[]>;
  /** A reviewed normalization plan as proposals and records; no repository byte is written. */
  storeNormalization(plan: DocumentNormalizationPlan, now: Date): Promise<StoredConvergenceResult>;
  /** Reviewed canonical drafts as proposals; no repository byte is written. */
  storeCanonicalization(
    drafts: readonly { path: string; beforeHash: string | null; content: string }[],
    now: Date,
  ): Promise<StoredConvergenceResult>;
}

export interface StoredConvergenceResult {
  storeVersion: number;
  proposals: { proposalId: string; documentPath: string }[];
  records: { path: string; change: "stored" | "removed" }[];
}

type ProposalKind = "normalization" | "canonicalization";

/** One reviewed change to a repository file; `content` is `null` for a deletion. */
interface ProposedFileChange {
  path: string;
  baseContentHash: string | null;
  content: string | null;
}

interface StoreChange {
  itemId: string;
  kind: KnowledgeItemKind;
  contentHash: string | null;
  bytes: Uint8Array | null;
}

const encode = (text: string) => new TextEncoder().encode(text);

/**
 * The document proposal of one change: a small manifest, with the proposed bytes in the store's
 * CAS by hash, because a document may be larger than one store item. One item per document and
 * kind, so a newer proposal for a document replaces the one it supersedes. `frozenListRemovals`
 * names the `.prettierignore` frozen-list lines applying it deletes in the same change, because
 * that list only shrinks (migration.md "Prettier").
 */
function proposalChange(
  kind: ProposalKind,
  change: ProposedFileChange,
  frozenListRemovals: readonly string[],
) {
  const bytes = change.content === null ? null : encode(change.content);
  const manifest = encode(
    `${canonicalJson({
      schemaVersion: 1,
      kind,
      documentPath: change.path,
      baseContentHash: change.baseContentHash,
      contentHash: bytes === null ? null : sha256(bytes),
      frozenListRemovals,
    })}\n`,
  );
  const itemId = knowledgeProposalItemId(`${kind}:${change.path}`);
  return {
    item: {
      itemId,
      kind: "document_proposal" as const,
      contentHash: sha256(manifest),
      bytes: manifest,
    },
    proposedBytes: bytes,
    // The event names the proposal by the same digest as its store item.
    proposalId: `kpr_${itemId.slice("proposal_".length)}`,
  };
}

/** A record keeps the item its migrated file has: the digest of its repository path. */
function recordItemId(path: string): string {
  return knowledgeStoreMigrationItemId("normalization_result", path)!;
}

/**
 * One write's request ID. It names the version it was decided on, so storing X, then Y, then X
 * again is three writes; without it the third would read as the first, already applied, and the
 * store would keep Y (Orin, #922). The same changes on the same version stay one request.
 */
function requestId(kind: ProposalKind, baseVersion: number, batch: readonly StoreChange[]): string {
  const changes = batch.map(({ itemId, contentHash }) => ({ itemId, contentHash }));
  return `kwr_${sha256(canonicalJson({ convergence: kind, baseVersion, changes })).slice(7, 31)}`;
}

async function storeChanges(
  storage: KnowledgeStoreStorage,
  input: {
    repositoryRoot: string;
    kind: ProposalKind;
    files: readonly ProposedFileChange[];
    records: readonly ProposedFileChange[];
    now: Date;
  },
): Promise<StoredConvergenceResult> {
  const listed = new Set(
    await frozenListPathsAmong(
      input.repositoryRoot,
      input.files.map((file) => file.path),
    ),
  );
  const proposals = input.files.map((file) => ({
    file,
    ...proposalChange(input.kind, file, listed.has(file.path) ? [file.path] : []),
  }));
  for (const proposal of proposals)
    if (proposal.proposedBytes !== null) await storage.artifacts.put(proposal.proposedBytes);
  const records: StoreChange[] = input.records.map((record) => {
    const bytes = record.content === null ? null : encode(record.content);
    return {
      itemId: recordItemId(record.path),
      kind: "normalization_result",
      contentHash: bytes === null ? null : sha256(bytes),
      bytes,
    };
  });
  // Proposals publish first: a record without its proposal would settle a document no one is
  // offered, while a proposal without its record is only proposed again, unchanged.
  const changes: StoreChange[] = [...proposals.map((proposal) => proposal.item), ...records];
  for (let offset = 0; offset < changes.length; offset += KNOWLEDGE_STORE_MIGRATION_BATCH) {
    const batch = changes.slice(offset, offset + KNOWLEDGE_STORE_MIGRATION_BATCH);
    const batchProposals = proposals.filter((proposal) => batch.includes(proposal.item));
    const baseVersion = readKnowledgeStore(storage).version;
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: requestId(input.kind, baseVersion, batch),
        origin: "lervo",
        baseVersion,
        afterRequestIds: [],
        changes: batch.map(({ itemId, kind, contentHash }) => ({ itemId, kind, contentHash })),
      },
      contents: new Map(
        batch.flatMap((change) =>
          change.bytes === null ? [] : [[change.contentHash!, change.bytes] as const],
        ),
      ),
      writer: "local",
      now: input.now,
      // `knowledge.proposal.recorded` admits `freshness` and `normalization` in schema 20, so a
      // canonical proposal is a store item without the event until a later schema admits its kind.
      withVersion: () =>
        input.kind === "normalization"
          ? batchProposals.map((proposal) => ({
              type: "knowledge.proposal.recorded" as const,
              payload: {
                projectId: storage.manifest.projectId,
                proposalId: proposal.proposalId,
                documentPathDigest: sha256(proposal.file.path),
                kind: "normalization" as const,
                state: "stored" as const,
              },
            }))
          : [],
    });
    // Lervo's own items apply in receipt order, so a refusal is a failure, not a race to retry.
    if (decision.outcome === "rejected")
      throw new KnowledgeConvergenceRuntimeError("knowledge_store_write_refused", {
        cause: decision.failureCode,
      });
  }
  return {
    storeVersion: readKnowledgeStore(storage).version,
    proposals: proposals.map((proposal) => ({
      proposalId: proposal.proposalId,
      documentPath: proposal.file.path,
    })),
    records: input.records.map((record) => ({
      path: record.path,
      change: record.content === null ? "removed" : "stored",
    })),
  };
}

/** Each stored record under the repository path its record ID gives. */
async function readStoredRecords(
  storage: KnowledgeStoreStorage,
): Promise<StoredDocumentNormalizationRecord[]> {
  const items = [...readKnowledgeStore(storage).items.values()].filter(
    (item) => item.kind === "normalization_result",
  );
  return Promise.all(
    items.map(async (item) => {
      const bytes = await readKnowledgeContent(storage, item.contentHash);
      const content = new TextDecoder().decode(bytes);
      return {
        // A record without a valid ID reads as invalid, at a path no valid record has.
        path:
          documentNormalizationRecordPath(content) ??
          `${RECORD_DIRECTORY}invalid/${item.itemId}.yaml`,
        content,
      };
    }),
  );
}

/** A plan's operations, split into the documents it proposes and the records it keeps. */
function normalizationChanges(plan: DocumentNormalizationPlan) {
  const changed = plan.operations.filter((operation) => operation.action !== "unchanged");
  const change = (operation: (typeof changed)[number]): ProposedFileChange => ({
    path: operation.path,
    baseContentHash:
      "expectedCurrentHash" in operation ? (operation.expectedCurrentHash ?? null) : null,
    content:
      operation.action === "delete" ? null : ((operation as { content?: string }).content ?? null),
  });
  const record = (operation: (typeof changed)[number]) =>
    operation.path.startsWith(RECORD_DIRECTORY);
  return {
    files: changed.filter((operation) => !record(operation)).map(change),
    records: changed.filter(record).map(change),
  };
}

/** Convergence results of the repository at `repositoryRoot`, kept in its host store. */
export function convergenceKnowledgeStoreAt(repositoryRoot: string): ConvergenceKnowledgeStore {
  return {
    version: () =>
      withKnowledgeStoreAt(repositoryRoot, async (storage) => readKnowledgeStore(storage).version),
    normalizationRecords: () => withKnowledgeStoreAt(repositoryRoot, readStoredRecords),
    storeNormalization: (plan, now) =>
      withKnowledgeStoreAt(repositoryRoot, (storage) =>
        storeChanges(storage, {
          repositoryRoot,
          kind: "normalization",
          ...normalizationChanges(plan),
          now,
        }),
      ),
    storeCanonicalization: (drafts, now) =>
      withKnowledgeStoreAt(repositoryRoot, (storage) =>
        storeChanges(storage, {
          repositoryRoot,
          kind: "canonicalization",
          files: drafts.map((draft) => ({
            path: draft.path,
            baseContentHash: draft.beforeHash,
            content: draft.content,
          })),
          records: [],
          now,
        }),
      ),
  };
}
