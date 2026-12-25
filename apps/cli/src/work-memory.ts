// Memory a command writes beside its own change, with no AI call: the decision a cancelled or
// superseded plan item makes (ADR-0701 decision 3), and the reason a review sent work back for
// (ADR-0885). The change itself is already made: a memory that cannot be written is said with its
// reason and never fails the command.
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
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
