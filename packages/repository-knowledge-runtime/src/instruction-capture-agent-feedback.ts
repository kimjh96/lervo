import { recordEffectNotice } from "@lervo/project";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import type {
  DurableInstructionCatalogInspection,
  InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";

import { AgentMemoryError, recordAgentMemory } from "./agent-memory-store.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { crossCheckCapturedInstruction } from "./instruction-capture-cross-check.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/**
 * ADR-0693 decision 2: an owner correction that owner-turn capture classifies as about the
 * addressed agent's own work becomes that agent's `feedback` memory entry instead of a rule. It
 * passes the same independent cross-check a rule does first. Every one is named in the
 * after-the-fact notice with the command that makes it a rule after all, so a rule never
 * disappears silently. Anything unsure, unchecked, or unwritable stays a rule: the caller then
 * takes the rule path.
 */
export type AgentFeedbackRoute = { outcome: "agent_feedback" } | { deferred: string } | null;

export async function routeOwnerFeedbackToAgent(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  now: Date;
  openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
}): Promise<AgentFeedbackRoute> {
  const feedback = input.assessment.agentFeedback ?? null;
  const agentId = input.capture.conversation?.agentId ?? null;
  if (
    input.assessment.captureClass !== "correction_of_agent_behavior" ||
    feedback?.applies !== "this_agent" ||
    agentId === null
  )
    return null;
  const root = input.context.storage.paths.repositoryRoot;
  const store = await (input.openStore ?? openKnowledgeStoreStorage)(root).catch(() => null);
  if (store === null) return null;
  try {
    if (!agentMemoryWritable(store)) return null;
    const check = await crossCheckCapturedInstruction({
      context: input.context,
      capture: input.capture,
      instruction: input.assessment.durableInstruction,
      catalogEntries: input.catalog.semanticCatalog.canonicalInstructions.entries,
      sourceRevision: input.catalog.sourceSnapshotId,
    });
    if ("reason" in check) return { deferred: check.reason };
    if (check.status !== "agree" && check.status !== "owner_wording") return null;
    let recorded;
    try {
      recorded = await recordAgentMemory(store, {
        entry: {
          schemaVersion: 1,
          agentId,
          workspaceId: null,
          subject: feedback.subject,
          kind: "feedback",
          text: feedback.text,
          scope: { paths: [], actions: [] },
          source: {
            origin: "owner_feedback",
            sessionDigest: null,
            workDigest: input.capture.promptDigest,
            evidence: [],
          },
          anchors: [],
          closesOn: [],
          level: "agent",
          recordedAt: input.now.toISOString(),
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } catch (error) {
      if (error instanceof AgentMemoryError) return null;
      throw error;
    }
    await recordEffectNotice(root, {
      noticeId: `owner_feedback_memory:${input.capture.captureId}`,
      occurredAt: input.now.toISOString(),
      effect: "owner_feedback_to_agent_memory",
      targets: [agentId, recorded.itemId],
      reason: `Your correction "${feedback.subject}" became ${agentId}'s memory, not a rule for every agent`,
      crossCheck: {
        reviewers: [check.status === "agree" ? "independent cross-check" : "owner wording"],
        verdict: "agreed",
      },
      undo: `lervo agent memory promote ${recorded.itemId}`,
    });
    return { outcome: "agent_feedback" };
  } finally {
    await store.close();
  }
}
