// ADR-0877: a hook's read of the work records its session's agent wrote in a stretch of the
// transcript, from the repository's own store: a linked worktree keeps no work records.
import { openProjectStorage } from "@lervo/project-storage";
import {
  agentWrittenRecords,
  turnWrittenRecords,
  type TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

/** The stretch, as it was read, and the agent whose records are looked for in it. */
export type WrittenRecordsStretch = Omit<Parameters<typeof turnWrittenRecords>[0], "read"> & {
  root: string;
  agent: { agentId: string; conversationId: string };
};

/** The records the agent wrote in the stretch; a store that cannot be read rejects. */
export function sessionWrittenRecords(
  stretch: WrittenRecordsStretch,
): Promise<TurnWrittenRecord[]> {
  const { root, agent, ...read } = stretch;
  return turnWrittenRecords({
    ...read,
    read: async (span) => {
      const storage = await openProjectStorage(root);
      try {
        return await agentWrittenRecords(
          storage,
          { kind: "agent", agentId: agent.agentId, workspaceId: agent.conversationId },
          span,
        );
      } finally {
        await storage.close();
      }
    },
  });
}
