// ADR-0693: a repository whose event writer is below schema 21 keeps no agent memory. Where agents
// work, that is never silent: the operating attention report and the health lines' Lervo debt name
// it until the writer is raised.
import type { AgentMemoryInactiveAttentionItemV1 } from "@lervo/application-contract";
import { agentMemoryEventSchemaVersion } from "@lervo/event-contract";
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import {
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";

export interface AgentMemoryInactive {
  readonly selectedSchemaVersion: number;
  /** Whether a launch record names an agent of the project, or a record did not read. */
  readonly agents: "recorded" | "records_unreadable";
}

/**
 * The project's inactive agent memory, or null when its writer records memory or no agent has
 * worked in it. A file, or one record in it, that does not read cannot rule an agent out, so it
 * reports too.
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
  const read = records.filter(readsAsLaunch);
  if (read.some((record) => record.projectId === projectId && record.agentId !== undefined))
    return { selectedSchemaVersion, agents: "recorded" };
  return read.length === records.length
    ? null
    : { selectedSchemaVersion, agents: "records_unreadable" };
}

/** A launch record whose agent, when it names one, reads too. */
function readsAsLaunch(value: unknown): value is HostedLaunchRecord {
  if (!isHostedLaunchRecord(value)) return false;
  const { agentId } = value as { agentId?: unknown };
  return agentId === undefined || typeof agentId === "string";
}

/** One Lervo debt item: no agent memory is kept in the repository until its schema is raised. */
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
        `${agentMemoryEventSchemaVersion}. lervo upgrade raises the schema, or says why it cannot.`,
    },
  ];
}
