// ADR-1161: normalization keeps pace with the agents its proposals wait for. Once enough proposals
// wait that no session was shown, it makes no more; what it made stays, and it goes on as they are
// shown, applied, or declined. Only normalization asks: a stale document's fix, an integration, and
// a missing back link never wait for this.
import {
  knowledgeStoreCreated,
  openReadOnlyKnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import { knowledgeAuthority, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import {
  inspectDocumentProposals,
  unshownDocumentProposals,
} from "./knowledge-proposal-lifecycle.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import { readKnowledgeStore } from "./knowledge-store.js";

/**
 * The proposals that may wait unshown before normalization stops making more. A proposal nobody's
 * change touches is handed out only after a week, and in the week measured for ADR-1161 agents
 * applied 19: this keeps about a week of their work ready, and no more.
 */
export const MAXIMUM_UNSHOWN_NORMALIZATION_PROPOSALS = 20;

export interface NormalizationBacklog {
  unshownProposals: number;
  limit: number;
}

export function normalizationBacklogFull(backlog: NormalizationBacklog | null): boolean {
  return backlog !== null && backlog.unshownProposals >= backlog.limit;
}

/**
 * How many normalization proposals wait that no session was shown, for a checkout or the view its
 * upkeep works in. `null` where the store does not hold the repository's knowledge: nothing there
 * waits for an agent. A store that cannot be read throws, and is never taken for an empty one.
 */
export async function readNormalizationBacklog(
  repositoryRoot: string,
): Promise<NormalizationBacklog | null> {
  const checkoutRoot = (await knowledgeStoreViewOf(repositoryRoot))?.checkoutRoot ?? repositoryRoot;
  if (!(await knowledgeStoreCreated(checkoutRoot))) return null;
  const storage = await openReadOnlyKnowledgeStoreStorage(checkoutRoot);
  try {
    if (knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) !== "store")
      return null;
    const { proposals } = await inspectDocumentProposals(storage, checkoutRoot);
    return {
      unshownProposals: unshownDocumentProposals(
        storage,
        proposals.filter(({ pending, kinds }) => pending && kinds.includes("normalization")),
      ).length,
      limit: MAXIMUM_UNSHOWN_NORMALIZATION_PROPOSALS,
    };
  } finally {
    await storage.close();
  }
}

/** Adds to a status how many documents wait for normalization and whether the backlog holds them. */
export async function withNormalizationBacklog(
  storage: Pick<ProjectStorage, "paths">,
  status: KnowledgeConvergenceStatus,
  read: typeof readNormalizationBacklog = readNormalizationBacklog,
): Promise<KnowledgeConvergenceStatus> {
  const counted = status.debtCounts ?? status.lastCountedDebt?.debtCounts;
  // Nothing counted is unknown, and the status then says nothing of waiting documents.
  if (counted === undefined || counted.normalization === 0) return status;
  const waitingDocuments = counted.normalization;
  try {
    const backlog = await read(storage.paths.repositoryRoot);
    if (backlog === null) return status;
    const state = normalizationBacklogFull(backlog) ? "full" : "open";
    return { ...status, normalizationBacklog: { state, waitingDocuments, ...backlog } };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      ...status,
      normalizationBacklog: {
        state: "unread",
        waitingDocuments,
        code: typeof code === "string" ? code : null,
      },
    };
  }
}
