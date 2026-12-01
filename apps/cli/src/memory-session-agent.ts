// Which agent's memory a hook reads or feeds (ADR-0693), and the hooks that could not tell. A
// served hook runs with the resident context server's environment, which may name whichever agent
// started that server, so only the session's launch record names the agent.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { lookUpSessionAgent, type SessionAgent } from "./session-agent.js";

/** One private record per checkout, next to the capture queue; it stands while hooks cannot tell. */
export const AGENT_MEMORY_UNATTRIBUTED = ".lervo/state/knowledge/agent-memory/unattributed.json";
const MAXIMUM_BYTES = 4096;

/** What a hook that could not tell the agent left undone: a turn's capture, or a delivery. */
export type AgentMemoryOccasion = "capture" | "delivery";

export interface AgentMemoryUnattributed {
  readonly reason: "launch_records_unreadable";
  /** The first and newest such hook since the records last read. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** Turns whose memory was not captured, and hook answers that carried no memory. */
  readonly captures: number;
  readonly deliveries: number;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/** What this checkout records of hooks that could not tell the agent, or null for none. */
export async function readAgentMemoryUnattributed(
  root: string,
): Promise<AgentMemoryUnattributed | null> {
  const file = await readPrivateJsonFile(resolve(root, AGENT_MEMORY_UNATTRIBUTED), MAXIMUM_BYTES);
  if (file.status !== "read") return null;
  const value = file.value as Record<string, unknown> | null;
  const captures = count(value?.captures);
  const deliveries = count(value?.deliveries);
  if (
    value?.reason !== "launch_records_unreadable" ||
    typeof value.firstAt !== "string" ||
    typeof value.lastAt !== "string" ||
    captures === null ||
    deliveries === null
  )
    return null;
  return {
    reason: value.reason,
    firstAt: value.firstAt,
    lastAt: value.lastAt,
    captures,
    deliveries,
  };
}

async function noteUnattributed(
  root: string,
  occasion: AgentMemoryOccasion,
  at: string,
): Promise<void> {
  const earlier = await readAgentMemoryUnattributed(root);
  const record: AgentMemoryUnattributed = {
    reason: "launch_records_unreadable",
    firstAt: earlier?.firstAt ?? at,
    lastAt: at,
    captures: (earlier?.captures ?? 0) + (occasion === "capture" ? 1 : 0),
    deliveries: (earlier?.deliveries ?? 0) + (occasion === "delivery" ? 1 : 0),
  };
  await writePrivateJsonFile(resolve(root, AGENT_MEMORY_UNATTRIBUTED), {
    schemaVersion: 1,
    ...record,
  });
}

/**
 * The agent whose memory a hook of the session reads or feeds, from its launch record, or null:
 * the owner's terminal and any session Lervo did not launch for an agent have none. When the
 * records do not read, the hook gets none either and is counted for the attention report; the
 * next hook that reads them removes the count.
 */
export async function memorySessionAgent(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  occasion: AgentMemoryOccasion;
  occurredAt: string;
  environment: NodeJS.ProcessEnv;
}): Promise<SessionAgent | null> {
  const lookup = await lookUpSessionAgent(
    input.provider,
    input.providerSessionId,
    input.environment,
  ).catch(() => ({ status: "unreadable" }) as const);
  // A record that cannot be written loses only the count; the hook goes without memory either way.
  if (lookup.status === "unreadable")
    await noteUnattributed(input.root, input.occasion, input.occurredAt).catch(() => undefined);
  else
    await rm(resolve(input.root, AGENT_MEMORY_UNATTRIBUTED), { force: true }).catch(
      () => undefined,
    );
  return lookup.status === "agent" ? lookup.agent : null;
}
