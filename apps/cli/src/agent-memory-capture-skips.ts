// Which agent a settled turn's memory belongs to (ADR-0693), and the turns a `Stop` could not
// attribute. A served `Stop` runs with the resident context server's environment, which may name
// whichever agent started that server, so only the session's launch record names the agent.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { lookUpSessionAgent, type SessionAgent } from "./session-agent.js";

/** One private record per checkout, next to the capture queue; it stands while turns are skipped. */
export const AGENT_MEMORY_CAPTURE_SKIPS =
  ".lervo/state/knowledge/agent-memory/capture-skipped.json";
const MAXIMUM_BYTES = 4096;

export interface AgentMemoryCaptureSkips {
  readonly reason: "launch_records_unreadable";
  /** The first and newest skipped `Stop` since the records last read. */
  readonly firstAt: string;
  readonly lastAt: string;
  readonly count: number;
}

/** The skipped turns this checkout records, or null for none or a record that does not read. */
export async function readAgentMemoryCaptureSkips(
  root: string,
): Promise<AgentMemoryCaptureSkips | null> {
  const file = await readPrivateJsonFile(resolve(root, AGENT_MEMORY_CAPTURE_SKIPS), MAXIMUM_BYTES);
  if (file.status !== "read") return null;
  const value = file.value as Partial<AgentMemoryCaptureSkips> | null;
  if (
    value?.reason !== "launch_records_unreadable" ||
    typeof value.firstAt !== "string" ||
    typeof value.lastAt !== "string" ||
    typeof value.count !== "number" ||
    !Number.isInteger(value.count)
  )
    return null;
  return {
    reason: value.reason,
    firstAt: value.firstAt,
    lastAt: value.lastAt,
    count: value.count,
  };
}

async function noteSkipped(root: string, at: string): Promise<void> {
  const earlier = await readAgentMemoryCaptureSkips(root);
  const skips: AgentMemoryCaptureSkips = {
    reason: "launch_records_unreadable",
    firstAt: earlier?.firstAt ?? at,
    lastAt: at,
    count: (earlier?.count ?? 0) + 1,
  };
  await writePrivateJsonFile(resolve(root, AGENT_MEMORY_CAPTURE_SKIPS), {
    schemaVersion: 1,
    ...skips,
  });
}

/**
 * The agent whose memory the session's settled turn feeds, from its launch record, or null: the
 * owner's terminal and any session Lervo did not launch for an agent capture nothing. When the
 * records do not read, nothing is captured either, and the turn is counted as skipped for the
 * attention report; the next `Stop` that reads them clears that count.
 */
export async function memoryAgentOfStop(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  occurredAt: string;
  environment: NodeJS.ProcessEnv;
}): Promise<SessionAgent | null> {
  const lookup = await lookUpSessionAgent(
    input.provider,
    input.providerSessionId,
    input.environment,
  ).catch(() => ({ status: "unreadable" }) as const);
  const skips = resolve(input.root, AGENT_MEMORY_CAPTURE_SKIPS);
  // A record that cannot be written loses only the count; the turn is skipped either way.
  if (lookup.status === "unreadable")
    await noteSkipped(input.root, input.occurredAt).catch(() => undefined);
  else await rm(skips, { force: true }).catch(() => undefined);
  return lookup.status === "agent" ? lookup.agent : null;
}
