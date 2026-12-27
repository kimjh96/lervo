import { listAgents } from "@lervo/agent-workforce";
import { mutateAgentOrganization } from "@lervo/project-storage";
import type { AgentContextHandoffRecordedEventPayload } from "@lervo/schemas";

import {
  activeAgent,
  appendContextEvent,
  artifactId,
  contextCoordinate,
  contextProjection,
} from "./agent-context-promotion.js";
import { CommandFailure } from "./command-error-output.js";

/** The version of the handoff manifest's fields. */
const HANDOFF_MANIFEST_SCHEMA_VERSION = 1;

/** What an ID of a context handoff starts with. */
const CONTEXT_HANDOFF_ID_PREFIX = "ach";

/** The refusal to hand over an entry that belongs to another agent. */
const CONTEXT_NOT_OWNED = {
  code: "agent_context_not_owned",
  message:
    "The handoff contains context not owned by the source agent. List what it owns with `lervo agent context inspect --agent <agent-id>`.",
} as const;

/** Records that one agent handed context entries it owns to another active agent. */
export async function handOffContext(
  root: string,
  handoff: { fromAgentId: string; toAgentId: string; contextEntryIds: string[] },
) {
  const { fromAgentId, toAgentId, contextEntryIds } = handoff;
  return mutateAgentOrganization(root, async (storage) => {
    const agents = await listAgents(root);
    activeAgent(agents, toAgentId);
    const source = contextProjection(storage, agents, fromAgentId);
    if (
      contextEntryIds.some(
        (entryId) => !source.entries.some((entry) => entry.contextEntryId === entryId),
      )
    ) {
      throw new CommandFailure(CONTEXT_NOT_OWNED.code, CONTEXT_NOT_OWNED.message);
    }
    const recordedAt = new Date().toISOString();
    const manifest = `${JSON.stringify({ schemaVersion: HANDOFF_MANIFEST_SCHEMA_VERSION, fromAgentId, toAgentId, contextEntryIds, recordedAt }, null, 2)}\n`;
    const artifact = await storage.artifacts.put(manifest);
    const content = {
      fromAgentId,
      toAgentId,
      contextEntryIds,
      manifestArtifactId: artifactId(artifact.contentHash),
      manifestContentHash: artifact.contentHash,
      manifestByteCount: artifact.byteCount,
      recordedAt,
    };
    const payload: AgentContextHandoffRecordedEventPayload = {
      contextHandoffId: contextCoordinate(CONTEXT_HANDOFF_ID_PREFIX, content),
      ...content,
    };
    appendContextEvent(storage, "agent.context.handoff.recorded", payload, recordedAt);
    return contextProjection(storage, agents, toAgentId);
  });
}
