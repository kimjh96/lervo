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
  AGENT_ID,
  agentInstructionBytes,
  fail,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  MAXIMUM_AGENT_INSTRUCTIONS,
  validAgentInstructionSource,
  validAgentInstructionText,
} from "./workforce-state-validation.js";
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

/** Writes the agent's instructions as `next` and records which one changed, by its digest. */
async function change(
  input: InstructionChange,
  next: (existing: readonly AgentInstruction[], now: Date) => AgentInstruction[],
  changed: (instructions: readonly AgentInstruction[]) => AgentInstruction,
  changeKind: "instruction_added" | "instruction_retired",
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
  const before = existing.instructions ?? [];
  const instructions = next(before, now);
  const item = changed(changeKind === "instruction_added" ? instructions : before);
  const { instructions: _before, ...rest } = existing;
  const agent: WorkforceAgent = {
    ...rest,
    ...(instructions.length === 0 ? {} : { instructions }),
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
        revision: agent.revision,
      },
    },
  });
}

/**
 * Adds one of the owner's instructions to the agent. `source` says where the owner's words came
 * from; the caller has checked them. Past the count or the byte budget it is refused, and the owner
 * retires an older one first.
 */
export async function addAgentInstruction(
  input: InstructionChange & {
    kind: AgentInstructionKind;
    text: string;
    source: AgentInstructionSource;
  },
): Promise<WorkforceAgent> {
  if (
    !KINDS.includes(input.kind) ||
    !validAgentInstructionText(input.text) ||
    !validAgentInstructionSource(input.source)
  )
    fail("agent_invalid", "The agent instruction is invalid.");
  const id = (now: Date) =>
    `ain_${sha256(`${input.agentId}\0${input.kind}\0${input.text}\0${now.toISOString()}`).slice(0, 24)}`;
  let added: AgentInstruction | undefined;
  return change(
    input,
    (existing, now) => {
      added = {
        instructionId: id(now),
        kind: input.kind,
        text: input.text,
        source: structuredClone(input.source),
        addedAt: now.toISOString(),
      };
      const next = [...existing, added];
      if (
        next.length > MAXIMUM_AGENT_INSTRUCTIONS ||
        agentInstructionBytes(next) > MAXIMUM_AGENT_INSTRUCTION_BYTES
      )
        fail(
          "agent_instruction_budget",
          `An agent keeps at most ${MAXIMUM_AGENT_INSTRUCTIONS} instructions of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes together; retire one first.`,
        );
      return next;
    },
    () => added!,
    "instruction_added",
  );
}

/** Retires one of the agent's instructions; one the agent does not hold is refused. */
export async function retireAgentInstruction(
  input: InstructionChange & { instructionId: string },
): Promise<WorkforceAgent> {
  return change(
    input,
    (existing) => {
      if (!existing.some((item) => item.instructionId === input.instructionId))
        fail("agent_invalid", "The agent holds no such instruction.");
      return existing.filter((item) => item.instructionId !== input.instructionId);
    },
    (before) => before.find((item) => item.instructionId === input.instructionId)!,
    "instruction_retired",
  );
}
