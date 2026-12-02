// ADR-0693: a repository whose event writer is below schema 21 keeps no agent memory. Where agents
// work, that is never silent: the operating attention report and the health lines' Lervo debt name
// it until an upgrade raises the writer.
import type { AgentMemoryInactiveAttentionItemV1 } from "@lervo/application-contract";
import { agentMemoryEventSchemaVersion } from "@lervo/event-contract";
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { HOSTED_LAUNCH_FILE_BYTES, hostedLaunchRecordsPath } from "./hosted-launch-records.js";

export interface AgentMemoryInactive {
  readonly selectedSchemaVersion: number;
  /** Whether a launch record names an agent of the project, or the records did not read. */
  readonly agents: "recorded" | "records_unreadable";
}

/**
 * The project's inactive agent memory, or null when its writer records memory or no agent has
 * worked in it. Records that do not read cannot rule an agent out, so they report too.
 */
export async function readAgentMemoryInactive(
  projectId: string,
  selectedSchemaVersion: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AgentMemoryInactive | null> {
  if (selectedSchemaVersion >= agentMemoryEventSchemaVersion) return null;
  const file = await readPrivateJsonFile(
    hostedLaunchRecordsPath(environment),
    HOSTED_LAUNCH_FILE_BYTES,
  );
  if (file.status === "absent") return null;
  const records =
    file.status === "read" ? (file.value as { records?: unknown } | null)?.records : null;
  if (!Array.isArray(records)) return { selectedSchemaVersion, agents: "records_unreadable" };
  const worked = records.some((value: unknown) => {
    const record = value as { projectId?: unknown; agentId?: unknown } | null;
    return record?.projectId === projectId && typeof record.agentId === "string";
  });
  return worked ? { selectedSchemaVersion, agents: "recorded" } : null;
}

/** One Lervo debt item: no agent memory is kept in the repository until an upgrade. */
export function agentMemoryInactiveAttentionItems(
  found: AgentMemoryInactive | null | undefined,
): AgentMemoryInactiveAttentionItemV1[] {
  if (found === null || found === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "agent_memory_inactive",
      itemId: "agent_memory_inactive",
      state: "lervo_debt",
      reasonCode: "event_schema_below_agent_memory",
      selectedSchemaVersion: found.selectedSchemaVersion,
      requiredSchemaVersion: agentMemoryEventSchemaVersion,
      agents: found.agents,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Lervo debt: new agent memory is not kept in this repository, because it writes event ` +
        `schema ${found.selectedSchemaVersion} and agent memory needs ` +
        `${agentMemoryEventSchemaVersion}. lervo upgrade raises it.`,
    },
  ];
}
