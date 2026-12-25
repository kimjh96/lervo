// Which agent's memory a hook reads or feeds (ADR-0693), and the hooks that could not tell. A
// served hook runs with the resident context server's environment, which may name whichever agent
// started that server, so only the session's launch record names the agent.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { lookUpSessionAgent, type SessionAgent, type SessionAgentLookup } from "./session-agent.js";

/** One private record per checkout, next to the capture queue. */
export const AGENT_MEMORY_UNATTRIBUTED = ".lervo/state/knowledge/agent-memory/unattributed.json";
/**
 * How long the record of a miss stays after its last failing hook, read again or not: a day, the
 * window of the commitment gate's `commitment_gate_unchecked` item, so both appear and clear
 * together. The missed memory itself is never recovered.
 */
export const AGENT_MEMORY_UNATTRIBUTED_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAXIMUM_BYTES = 4096;

/** What a hook that could not tell the agent left undone: a turn's capture, or a delivery. */
export type AgentMemoryOccasion = "capture" | "delivery";

export interface AgentMemoryUnattributed {
  readonly reason: "launch_records_unreadable";
  /** The first and newest such hook. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** When a hook read the records again, or null while they still do not read. */
  readonly recoveredAt: string | null;
  /** Turns whose memory was not captured, and hook answers that carried no memory. */
  readonly captures: number;
  readonly deliveries: number;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/** Whether a record's last failing hook is over a day old at `now`, so nothing shows it. */
export function agentMemoryUnattributedExpired(
  record: AgentMemoryUnattributed,
  now: Date,
): boolean {
  return now.getTime() - new Date(record.lastAt).getTime() > AGENT_MEMORY_UNATTRIBUTED_RETENTION_MS;
}

/** What this checkout records of hooks that could not tell the agent, or null for none. */
export async function readAgentMemoryUnattributed(
  root: string,
): Promise<AgentMemoryUnattributed | null> {
  const reading = await agentMemoryUnattributedReading(root);
  return reading === "unreadable" ? null : reading;
}

/** The same record, telling one that is there and does not read from one that is not there. */
export async function agentMemoryUnattributedReading(
  root: string,
): Promise<AgentMemoryUnattributed | "unreadable" | null> {
  const file = await readPrivateJsonFile(resolve(root, AGENT_MEMORY_UNATTRIBUTED), MAXIMUM_BYTES);
  if (file.status === "absent") return null;
  if (file.status !== "read") return "unreadable";
  const value = file.value as Record<string, unknown> | null;
  const captures = count(value?.captures);
  const deliveries = count(value?.deliveries);
  const recoveredAt = value?.recoveredAt ?? null;
  if (
    value?.reason !== "launch_records_unreadable" ||
    typeof value.firstAt !== "string" ||
    typeof value.lastAt !== "string" ||
    (recoveredAt !== null && typeof recoveredAt !== "string") ||
    captures === null ||
    deliveries === null
  )
    return "unreadable";
  return {
    reason: value.reason,
    firstAt: value.firstAt,
    lastAt: value.lastAt,
    recoveredAt,
    captures,
    deliveries,
  };
}

function writeUnattributed(root: string, record: AgentMemoryUnattributed): Promise<void> {
  return writePrivateJsonFile(resolve(root, AGENT_MEMORY_UNATTRIBUTED), {
    schemaVersion: 1,
    ...record,
  });
}

/**
 * Counts one hook that could not tell the agent. A miss within a day of the last one adds to the
 * same record, recovered or not, so the owner still sees the earlier loss; a later one starts anew.
 */
async function noteUnattributed(
  root: string,
  occasion: AgentMemoryOccasion,
  at: string,
): Promise<void> {
  const read = await readAgentMemoryUnattributed(root);
  const earlier = read !== null && agentMemoryUnattributedExpired(read, new Date(at)) ? null : read;
  await writeUnattributed(root, {
    reason: "launch_records_unreadable",
    firstAt: earlier?.firstAt ?? at,
    lastAt: at,
    recoveredAt: null,
    captures: (earlier?.captures ?? 0) + (occasion === "capture" ? 1 : 0),
    deliveries: (earlier?.deliveries ?? 0) + (occasion === "delivery" ? 1 : 0),
  });
}

/**
 * A hook read the records: an open miss is marked recovered, never removed, because the memory
 * it lost does not come back (rule: an unfinished check stays visible); only an expired one goes.
 */
async function noteReadable(root: string, at: string): Promise<void> {
  const record = await readAgentMemoryUnattributed(root);
  if (record === null) return;
  if (agentMemoryUnattributedExpired(record, new Date(at)))
    await rm(resolve(root, AGENT_MEMORY_UNATTRIBUTED), { force: true });
  else if (record.recoveredAt === null)
    await writeUnattributed(root, { ...record, recoveredAt: at });
}

/**
 * The agent whose memory a hook of the session reads or feeds, from its launch record, or null:
 * the owner's terminal and any session Lervo did not launch for an agent have none. When the
 * records do not read, the hook gets none either and is counted for the attention report; the
 * next hook that reads them marks that count recovered.
 */
export async function memorySessionAgent(
  input: Parameters<typeof memorySessionLookup>[0],
): Promise<SessionAgent | null> {
  const lookup = await memorySessionLookup(input);
  return lookup.status === "agent" ? lookup.agent : null;
}

/**
 * The launch records' whole answer for a hook's session, noting a miss as `memorySessionAgent`
 * does. The acknowledgement gate needs `unreadable` apart from `none`: an unknown session's action
 * is recorded as unchecked, never as a person's.
 */
export async function memorySessionLookup(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  occasion: AgentMemoryOccasion;
  occurredAt: string;
  environment: NodeJS.ProcessEnv;
}): Promise<SessionAgentLookup> {
  const lookup = await lookUpSessionAgent(
    input.provider,
    input.providerSessionId,
    input.environment,
  ).catch(() => ({ status: "unreadable" }) as const);
  // A record that cannot be written loses only the count; the hook goes without memory either way.
  await (
    lookup.status === "unreadable"
      ? noteUnattributed(input.root, input.occasion, input.occurredAt)
      : noteReadable(input.root, input.occurredAt)
  ).catch(() => undefined);
  return lookup;
}
