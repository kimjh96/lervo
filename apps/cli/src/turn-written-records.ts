// ADR-0877: reads of the work records agents wrote, from the store of the checkout they work in: a
// hook's, of those its session's agent wrote in a stretch of the transcript, and a report's, of
// the work handed out in a period (ADR-0883).
import { openProjectStorage } from "@lervo/project-storage";
import {
  agentWrittenRecords,
  storedAssignmentsGivenOut,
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

/** The items by which agents gave each other work since then; a store that cannot be read rejects. */
export async function assignmentsHandedOut(root: string, since: Date): Promise<string[]> {
  const storage = await openProjectStorage(root);
  try {
    return await storedAssignmentsGivenOut(storage, since);
  } finally {
    await storage.close();
  }
}
