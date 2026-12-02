// ADR-0693 capture reads an agent's queued turns in batches, because the host admits few background
// calls while agents work (ADR-0675): which turns the next call reads, and the two calls themselves.
import {
  AGENT_MEMORY_BATCH_LIMIT,
  agentMemoryCaptureInstruction,
  agentMemoryCaptureRequest,
  agentMemoryCrossCheckInstruction,
  agentMemoryCrossCheckRequest,
  parseAgentMemoryCaptureResponse,
  parseAgentMemoryCrossCheckResponse,
  sha256,
  type AgentMemoryTurnInput,
  type ProposedAgentMemory,
} from "@lervo/repository-knowledge";

import type { AgentMemoryHoldReason, QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

export const AGENT_MEMORY_CAPTURE_STAGE = "agent_memory_capture";
export const AGENT_MEMORY_CROSS_CHECK_STAGE = "agent_memory_cross_check";
/** A turn's prompt and reply hold at most 16 KiB each, so one call reads at least three turns. */
const BATCH_BYTES = 96 * 1024;

/** Why a call answered nothing: the turns wait, and a deferral ends the cycle's calls. */
export interface BatchHold {
  readonly held: AgentMemoryHoldReason;
  readonly stopCycle: boolean;
}

/**
 * How many turns share a call after `attempts` failures of their own: fewer each time, so a turn
 * that makes its batch fail is soon read alone and the others are not abandoned with it.
 */
function batchLimit(attempts: number): number {
  if (attempts === 0) return AGENT_MEMORY_BATCH_LIMIT;
  return attempts === 1 ? 4 : 1;
}

/**
 * The turns the next call reads: one agent's, oldest first, with the same number of failures.
 * Turns whose proposals wait for the cross-check come before turns nothing was proposed from, so
 * a call that was made is finished before another is begun.
 */
export function nextAgentMemoryBatch(
  turns: readonly QueuedAgentMemoryTurn[],
): QueuedAgentMemoryTurn[] {
  const proposed = turns.filter((turn) => turn.proposed !== undefined);
  const candidates = proposed.length > 0 ? proposed : turns;
  const first = candidates[0];
  if (first === undefined) return [];
  const attempts = first.held?.attempts ?? 0;
  return candidates
    .filter((turn) => turn.agentId === first.agentId && (turn.held?.attempts ?? 0) === attempts)
    .slice(0, batchLimit(attempts));
}

/** The leading turns whose text fits one call; always at least one. */
export function fittingTurns<T extends { input: AgentMemoryTurnInput }>(read: readonly T[]): T[] {
  let bytes = 0;
  const fitting: T[] = [];
  for (const turn of read) {
    bytes += Buffer.byteLength(turn.input.prompt) + Buffer.byteLength(turn.input.reply);
    if (fitting.length > 0 && bytes > BATCH_BYTES) break;
    fitting.push(turn);
  }
  return fitting;
}

function callIdentity(turns: readonly QueuedAgentMemoryTurn[], stage: string, prefix: string) {
  const ids = turns.map((turn) => turn.contextEventId).join("\0");
  return {
    captureId: `kcap_${sha256(`${stage}\0${ids}`).slice(7, 31)}`,
    runPrefix: prefix,
    turnEventPrefix: "kmem",
    stage,
  };
}

/** Each turn's proposals from the capture call, in order, or why it did not answer. */
export async function proposeAgentMemory(
  context: InstructionCaptureContext,
  turns: readonly QueuedAgentMemoryTurn[],
  inputs: readonly AgentMemoryTurnInput[],
  existingSubjects: string[],
): Promise<ProposedAgentMemory[][] | BatchHold> {
  const call = await runGovernedCaptureCall({
    context,
    call: callIdentity(turns, AGENT_MEMORY_CAPTURE_STAGE, "memcapture"),
    systemPrompt: agentMemoryCaptureInstruction,
    catalogEntries: [],
    sourceRevision: turns.at(-1)?.revisionAfter ?? "unrevisioned",
    request: async () => agentMemoryCaptureRequest({ turns: inputs, existingSubjects }),
  });
  if (call.status === "deferred") return { held: "provider_deferred", stopCycle: true };
  if (call.status === "failed") return { held: "capture_failed", stopCycle: false };
  try {
    return parseAgentMemoryCaptureResponse(call.value, inputs.length);
  } catch {
    return { held: "capture_failed", stopCycle: false };
  }
}

/** Each turn's proposals the independent check agreed with, in order, or why it did not settle. */
export async function crossCheckAgentMemory(
  context: InstructionCaptureContext,
  turns: readonly QueuedAgentMemoryTurn[],
  inputs: readonly AgentMemoryTurnInput[],
  proposed: readonly (readonly ProposedAgentMemory[])[],
): Promise<ProposedAgentMemory[][] | BatchHold> {
  const call = await runGovernedCaptureCall({
    context,
    call: callIdentity(turns, AGENT_MEMORY_CROSS_CHECK_STAGE, "memcheck"),
    systemPrompt: agentMemoryCrossCheckInstruction,
    catalogEntries: [],
    sourceRevision: turns.at(-1)?.revisionAfter ?? "unrevisioned",
    request: async () => agentMemoryCrossCheckRequest({ turns: inputs, proposed }),
  });
  if (call.status === "deferred") return { held: "provider_deferred", stopCycle: true };
  if (call.status === "failed") return { held: "cross_check_failed", stopCycle: false };
  try {
    const agreed = parseAgentMemoryCrossCheckResponse(call.value, proposed.flat().length);
    let index = 0;
    return proposed.map((entries) => entries.filter(() => agreed.has(index++)));
  } catch {
    return { held: "cross_check_unsettled", stopCycle: false };
  }
}
