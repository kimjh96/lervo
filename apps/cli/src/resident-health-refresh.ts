// What one resident of this host does to refresh the health of its repository: the projections, in
// the process beside it (ADR-1110), then the documents that health counts as unlinked (ADR-1108).
import type { ProjectStorage } from "@lervo/project-storage";
import {
  moveUnlinkedDocumentWork,
  type startAutonomousKnowledgeWorker,
} from "@lervo/repository-knowledge-runtime";

import type { RefreshProjections } from "./resident-projection-process.js";
import { ownerDelegateParty } from "./work-room-owner-delegate.js";

type ResidentHealth = Pick<Parameters<typeof startAutonomousKnowledgeWorker>[0], "refreshHealth">;

/**
 * Refreshes what health reads, then gives the unlinked documents to somebody. The second reads the
 * link web that the first writes, so it waits for it and does not run after a refresh that failed
 * or that a stop ended. It writes work records, so it stays in the resident, which holds `storage`.
 * A host without a way to refresh does neither.
 */
export function residentHealthRefresh(input: {
  readonly root: string;
  readonly storage: ProjectStorage;
  readonly now: () => Date;
  readonly refresh: RefreshProjections | undefined;
}): ResidentHealth {
  const { root, storage, now, refresh } = input;
  if (refresh === undefined) return {};
  const handler = () => ownerDelegateParty(root);
  return {
    refreshHealth: async (movedAt, ended) => {
      await refresh(root, movedAt, ended);
      if (ended.aborted) return;
      await moveUnlinkedDocumentWork({ storage, root, handler, now: now() });
    },
  };
}
