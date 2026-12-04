// ADR-0701: the work and plan commands write the agent memory their change makes, in the same
// command and with no AI call. The change itself is already made: a memory that cannot be written
// is said with its reason and never fails the command.
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
import type { WorkLedger } from "@lervo/repository-knowledge";
import {
  createAgentMemoryEvidenceCheck,
  readPlanLedger,
  recordWorkMemory,
  type WorkMemoryChange,
} from "@lervo/repository-knowledge-runtime";

import type { CliIo } from "./types.js";

interface WorkMemoryInput {
  storage: ProjectStorage;
  /** The checkout whose Git answers for commits and tags. */
  repositoryRoot: string;
  change: WorkMemoryChange;
  now: Date;
}

/** Writes the memory and returns why none was kept, or null when it was or had nothing to keep. */
export async function keepWorkMemory(input: WorkMemoryInput): Promise<string | null> {
  let reason: string | null;
  try {
    const store = await openKnowledgeStoreStorage(input.storage.paths.repositoryRoot);
    try {
      reason = await recordWorkMemory(
        store,
        input.change,
        createAgentMemoryEvidenceCheck({
          repositoryRoot: input.repositoryRoot,
          readPlanLedger: () => readPlanLedger(input.storage),
        }),
        input.now,
      );
    } finally {
      await store.close();
    }
  } catch {
    reason = "knowledge_store_unavailable";
  }
  return reason === "no_text" ? null : reason;
}

/** The line a text caller is told when no memory was kept. */
export const memoryMissText = (reason: string): string =>
  `Lervo kept no agent memory of this change (${reason}).\n`;

/** Writes the memory, and says on stderr when none was kept. */
export async function rememberWork(input: WorkMemoryInput & { io: CliIo }): Promise<void> {
  const reason = await keepWorkMemory(input);
  if (reason !== null) input.io.stderr(memoryMissText(reason));
}

/**
 * The memory `lervo work done` makes, or null for none: a result without a verdict and with a
 * commit is the worker's; a `problem` verdict is feedback to the reviewed work's worker. An
 * approval makes none, with or without its commit, because the reviewer did not do that work.
 */
export function workDoneMemory(ledger: WorkLedger, itemId: string): WorkMemoryChange | null {
  const record = ledger.records.get(itemId);
  const result = record?.result;
  if (record === undefined || result == null || record.worker.kind !== "agent") return null;
  if (result.verdict === null)
    return result.commit === null
      ? null
      : {
          kind: "work_done",
          worker: { agentId: record.worker.agentId, workspaceId: record.worker.workspaceId },
          item: { itemId: record.itemId, title: record.title, doneWhen: record.doneWhen },
          commit: result.commit,
        };
  if (result.verdict !== "problem") return null;
  const reviewed = ledger.records.get(record.reviews ?? "");
  if (reviewed === undefined || reviewed.worker.kind !== "agent") return null;
  return {
    kind: "review_problem",
    worker: { agentId: reviewed.worker.agentId, workspaceId: reviewed.worker.workspaceId },
    reviewerAgentId: record.worker.agentId,
    item: { itemId: reviewed.itemId, title: reviewed.title },
    commit: result.commit ?? reviewed.result?.commit ?? null,
  };
}
