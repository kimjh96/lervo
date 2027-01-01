// The owner's instructions for one agent (pli_713c2e93): its persona, its focus, its habits, each
// in the owner's own words with where they came from, within a small byte budget. The agent record
// keeps the text; the identity event keeps only a digest of it.
import { createHash } from "node:crypto";

import { registry } from "./agent-registry.js";
import type {
  AgentInstruction,
  AgentInstructionKind,
  AgentInstructionSource,
  WorkforceAgent,
  WorkforceEventRecorder,
} from "./types.js";
import {
  agentInstructionBytes,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  MAXIMUM_AGENT_INSTRUCTIONS,
  MAXIMUM_ENDED_INSTRUCTION_CAPTURES,
  validAgentInstructionCapture,
  validAgentInstructionSource,
  validAgentInstructionText,
} from "./agent-instruction-validation.js";
import { AGENT_ID, fail } from "./workforce-state-validation.js";
import { transition } from "./workforce-state-io.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const KINDS: readonly AgentInstructionKind[] = ["persona", "focus", "habit"];

interface InstructionChange {
  repositoryRoot: string;
  agentId: string;
  expectedRevision: number;
  actorAgentId?: string;
  now?: Date;
  recordEvent?: WorkforceEventRecorder;
}

/** What one change leaves the agent with, and which instruction came or went. */
interface ChangedInstructions {
  instructions: AgentInstruction[];
  changeKind: "instruction_added" | "instruction_replaced" | "instruction_retired";
  /** The one added or retired; of a replacement, the new one. */
  item: AgentInstruction;
  replaced?: AgentInstruction;
}

/** The captures of instructions that have left the agent, with those `next` leaves out. */
function endedCaptures(agent: WorkforceAgent, next: readonly AgentInstruction[]): string[] {
  const held = new Set(next.map(({ captureId }) => captureId));
  const left = (agent.instructions ?? []).flatMap(({ captureId }) =>
    captureId === undefined || held.has(captureId) ? [] : [captureId],
  );
  // An older CLI can bring one back that has left before; the record names each once.
  return [...new Set([...(agent.endedInstructionCaptures ?? []), ...left])].slice(
    -MAXIMUM_ENDED_INSTRUCTION_CAPTURES,
  );
}

/** Writes what `next` makes of the agent's instructions, and records the change by digests. */
async function change(
  input: InstructionChange,
  next: (existing: readonly AgentInstruction[], now: Date) => ChangedInstructions,
): Promise<WorkforceAgent> {
  if (!AGENT_ID.test(input.agentId)) fail("agent_invalid", "The agent is invalid.");
  const now = input.now ?? new Date();
  const current = await registry(input.repositoryRoot);
  const index = current.value.agents.findIndex((agent) => agent.agentId === input.agentId);
  if (index < 0) fail("agent_not_found", "The agent does not exist.");
  const existing = current.value.agents[index]!;
  if (
    existing.revision !== input.expectedRevision ||
    existing.status === "retired" ||
    existing.origin === "lervo"
  )
    fail("agent_state_conflict", "The agent revision, lifecycle, or origin conflicts.");
  const { instructions, changeKind, item, replaced } = next(existing.instructions ?? [], now);
  const { instructions: _before, ...rest } = existing;
  const ended = endedCaptures(existing, instructions);
  const agent: WorkforceAgent = {
    ...rest,
    ...(instructions.length === 0 ? {} : { instructions }),
    ...(ended.length === 0 ? {} : { endedInstructionCaptures: ended }),
    revision: existing.revision + 1,
    updatedAt: now.toISOString(),
  };
  const agents = current.value.agents.map((candidate, candidateIndex) =>
    candidateIndex === index ? agent : candidate,
  );
  return transition({
    path: current.path,
    lockPath: current.lockPath,
    now,
    content: `${JSON.stringify({ ...current.value, agents }, null, 2)}\n`,
    result: structuredClone(agent),
    ...(input.recordEvent === undefined ? {} : { recordEvent: input.recordEvent }),
    expectedBefore: current.source,
    event: {
      type: "agent.identity.changed",
      occurredAt: agent.updatedAt,
      actorAgentId: input.actorAgentId ?? null,
      payload: {
        changeKind,
        agentId: agent.agentId,
        instructionId: item.instructionId,
        instructionKind: item.kind,
        instructionSha256: sha256(item.text),
        ...(replaced === undefined
          ? {}
          : {
              replacedInstructionId: replaced.instructionId,
              replacedInstructionSha256: sha256(replaced.text),
            }),
        revision: agent.revision,
      },
    },
  });
}

interface GivenInstruction {
  text: string;
  source: AgentInstructionSource;
  captureId?: string;
}

function given(
  agentId: string,
  kind: AgentInstructionKind,
  { text, source, captureId }: GivenInstruction,
  now: Date,
): AgentInstruction {
  if (
    !KINDS.includes(kind) ||
    !validAgentInstructionText(text) ||
    !validAgentInstructionSource(source) ||
    !validAgentInstructionCapture(captureId)
  )
    fail("agent_invalid", "The agent instruction is invalid.");
  const addedAt = now.toISOString();
  return {
    instructionId: `ain_${sha256(`${agentId}\0${kind}\0${text}\0${addedAt}`).slice(0, 24)}`,
    kind,
    text,
    source: structuredClone(source),
    addedAt,
    ...(captureId === undefined ? {} : { captureId }),
  };
}

function withinBudget(instructions: AgentInstruction[]): AgentInstruction[] {
  if (
    instructions.length > MAXIMUM_AGENT_INSTRUCTIONS ||
    agentInstructionBytes(instructions) > MAXIMUM_AGENT_INSTRUCTION_BYTES
  )
    fail(
      "agent_instruction_budget",
      `An agent keeps at most ${MAXIMUM_AGENT_INSTRUCTIONS} instructions of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes together; retire one first.`,
    );
  return instructions;
}

function held(existing: readonly AgentInstruction[], instructionId: string): AgentInstruction {
  const item = existing.find((candidate) => candidate.instructionId === instructionId);
  return item ?? fail("agent_invalid", "The agent holds no such instruction.");
}

/**
 * Adds one of the owner's instructions to the agent. `source` says where the owner's words came
 * from; the caller has checked them. Past the count or the byte budget it is refused, and the owner
 * retires an older one first.
 */
export async function addAgentInstruction(
  input: InstructionChange & GivenInstruction & { kind: AgentInstructionKind },
): Promise<WorkforceAgent> {
  return change(input, (existing, now) => {
    const item = given(input.agentId, input.kind, input, now);
    return {
      instructions: withinBudget([...existing, item]),
      changeKind: "instruction_added",
      item,
    };
  });
}

/**
 * Puts a new text in the place of one instruction the agent holds, of the same kind, in one write:
 * the agent never holds both or neither, and the new one keeps the old text beside it. Any refusal
 * leaves the old one.
 */
export async function replaceAgentInstruction(
  input: InstructionChange & GivenInstruction & { instructionId: string },
): Promise<WorkforceAgent> {
  return change(input, (existing, now) => {
    const replaced = held(existing, input.instructionId);
    const { instructionId, text, source, addedAt } = replaced;
    const item: AgentInstruction = {
      ...given(input.agentId, replaced.kind, input, now),
      replaced: { instructionId, text, source, addedAt },
    };
    return {
      instructions: withinBudget(
        existing.map((candidate) => (candidate === replaced ? item : candidate)),
      ),
      changeKind: "instruction_replaced",
      item,
      replaced,
    };
  });
}

/** Retires one of the agent's instructions; one the agent does not hold is refused. */
export async function retireAgentInstruction(
  input: InstructionChange & { instructionId: string },
): Promise<WorkforceAgent> {
  return change(input, (existing) => {
    const item = held(existing, input.instructionId);
    return {
      instructions: existing.filter((candidate) => candidate !== item),
      changeKind: "instruction_retired",
      item,
    };
  });
}
