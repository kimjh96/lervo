import { addAgentInstruction, listAgents, type WorkforceAgent } from "@lervo/agent-workforce";
import { recordEffectNotice } from "@lervo/project";
import {
  AGENT_INSTRUCTION_CROSS_CHECK_TASK,
  agentInstructionCrossCheckInstruction,
  agentInstructionCrossCheckRequest,
  ownerSaid,
  parseAgentInstructionCrossCheckResponse,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";

import { exchangeOf } from "./instruction-capture-exchange.js";
import { teamAgentNames } from "./instruction-capture-owner-turn.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

/**
 * pli_e80445c3: an owner's instruction for the one agent the owner wrote to (its persona, focus, or
 * a habit) is kept on that agent, in the owner's own words with where they came from, instead of
 * as a rule for every agent. Only an app message addressed to a known team agent routes; every
 * quoted sentence must be the owner's own, and the independent check must agree that it is meant
 * for that agent alone. Anything else, a full instruction budget included, stays a rule: the
 * caller then takes the rule path. Each one is named in the after-the-fact notice.
 */
export type AgentInstructionRoute = { outcome: "agent_instruction" } | { deferred: string } | null;

/** The owner's messages the capture settles: its exchange's earlier ones, then its own. */
function ownerMessages(capture: QueuedInstructionCapture): QueuedInstructionCapture[] {
  return [...(exchangeOf(capture)?.earlier ?? []), capture];
}

/**
 * The team agent an owner message was delivered to, which could keep its instruction; null for a
 * message to no agent, or to one retired, unknown, or of Lervo's own.
 */
export async function addressedTeamAgent(
  root: string,
  capture: QueuedInstructionCapture,
): Promise<WorkforceAgent | null> {
  const agentId = capture.addressedAgentId ?? null;
  if (agentId === null) return null;
  const agent = (await listAgents(root, { readOnly: true }).catch(() => [])).find(
    (candidate) => candidate.agentId === agentId,
  );
  return agent === undefined || agent.status === "retired" || agent.origin === "lervo"
    ? null
    : agent;
}

/** What the capture assessment is told of that agent: the same the agent instruction check is. */
export async function addressedAgentForCapture(
  root: string,
  capture: QueuedInstructionCapture,
): Promise<{ agentId: string; displayName: string; roleId: string } | null> {
  const agent = await addressedTeamAgent(root, capture);
  return agent === null
    ? null
    : { agentId: agent.agentId, displayName: agent.displayName, roleId: agent.roleId };
}

export async function routeOwnerInstructionToAgent(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  now: Date;
}): Promise<AgentInstructionRoute> {
  const instruction = input.assessment.agentInstruction ?? null;
  const agentId = input.capture.addressedAgentId ?? null;
  if (
    input.assessment.captureClass !== "durable_instruction" ||
    instruction === null ||
    agentId === null ||
    input.capture.messageId === undefined
  )
    return null;
  // Only words delivered to this same agent can be its instruction; another agent's are not.
  const record = ownerMessages(input.capture);
  const messages = record.filter((message) => message.addressedAgentId === agentId);
  const root = input.context.storage.paths.repositoryRoot;
  // The team agents' @names a message starts with only say whom it is for; any other @word is said.
  const addressees = await teamAgentNames(root);
  // The text kept on the agent is the owner's own: every quoted sentence is in a message they sent.
  if (
    !instruction.ownerWords.every((words) =>
      messages.some((message) => ownerSaid(message.ownerTurn, words, addressees)),
    )
  )
    return null;
  const agent = await addressedTeamAgent(root, input.capture);
  if (agent === null) return null;
  const call = await runGovernedCaptureCall({
    context: input.context,
    call: {
      captureId: input.capture.captureId,
      runPrefix: "instructioncheck",
      turnEventPrefix: "kaic",
      stage: AGENT_INSTRUCTION_CROSS_CHECK_TASK,
    },
    systemPrompt: agentInstructionCrossCheckInstruction,
    catalogEntries: input.catalog.semanticCatalog.canonicalInstructions.entries,
    sourceRevision: input.catalog.sourceSnapshotId,
    request: async () =>
      agentInstructionCrossCheckRequest({
        // The whole record, so a later message to another agent that takes the words back counts.
        ownerText: record.map((message) => message.ownerTurn).join("\n\n"),
        precedingAgentTurn: input.capture.precedingAgentTurn,
        instruction,
        agent: { agentId, displayName: agent.displayName, roleId: agent.roleId },
      }),
  });
  if (call.status === "deferred") return { deferred: call.reason };
  if (call.status !== "assessed") return null;
  let verdict: "agree" | "disagree";
  try {
    verdict = parseAgentInstructionCrossCheckResponse(call.value);
  } catch {
    return null;
  }
  if (verdict !== "agree") return null;
  const messageIds = messages.flatMap((message) =>
    message.messageId === undefined ? [] : [message.messageId],
  );
  let added;
  try {
    added = await addAgentInstruction({
      repositoryRoot: root,
      agentId,
      expectedRevision: agent.revision,
      kind: instruction.kind,
      text: instruction.ownerWords.join(" "),
      source: {
        via: "app",
        messageIds,
        saidAt: input.capture.saidAt ?? input.capture.enqueuedAt,
      },
      now: input.now,
    });
  } catch {
    // A full budget, an agent that changed meanwhile, or bytes the agent refuses: it stays a rule.
    return null;
  }
  const kept = added.instructions?.at(-1);
  await recordEffectNotice(root, {
    noticeId: `owner_instruction_agent:${input.capture.captureId}`,
    occurredAt: input.now.toISOString(),
    effect: "owner_instruction_to_agent",
    targets: [agentId, ...(kept === undefined ? [] : [kept.instructionId])],
    reason: `Your ${instruction.kind} for ${agent.displayName} is kept on that agent, not as a rule for every agent`,
    crossCheck: { reviewers: ["independent cross-check"], verdict: "agreed" },
    undo:
      kept === undefined
        ? `lervo agent instructions list --agent ${agentId}`
        : `lervo agent instructions retire --agent ${agentId} --instruction ${kept.instructionId} --revision ${added.revision} --write`,
  }).catch(() => undefined);
  return { outcome: "agent_instruction" };
}
