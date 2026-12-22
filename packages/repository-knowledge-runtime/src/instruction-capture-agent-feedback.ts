import { recordEffectNotice } from "@lervo/project";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_FEEDBACK_CROSS_CHECK_TASK,
  agentFeedbackCrossCheckInstruction,
  agentFeedbackCrossCheckRequest,
  lessonPaths,
  namedFiles,
  parseAgentFeedbackCrossCheckResponse,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";

import { AgentMemoryError, recordAgentMemory } from "./agent-memory-store.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { readKnowledgeRuleScopeRepository } from "./knowledge-rule-scope-map.js";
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

/**
 * The files the correction is about, so an edit there brings it (ADR-0895): those the owner's words
 * or the lesson name, else those of the agent's turn the owner answered, marked as such because the
 * correction holds without them. Null when the repository's files could not be listed; no path when
 * nobody named one.
 */
async function feedbackPaths(
  root: string,
  said: { readonly owner: string; readonly before: string },
): Promise<{ paths: string[]; pathsFrom?: "answered_turn" } | null> {
  let repository: string[];
  try {
    repository = (await readKnowledgeRuleScopeRepository(root)).trackedPaths;
  } catch {
    return null;
  }
  const named = (text: string) => namedFiles(text, { changed: [], repository });
  const own = named(said.owner);
  if (own.length > 0) return { paths: lessonPaths(own) };
  const answered = lessonPaths(named(said.before));
  return answered.length === 0 ? { paths: [] } : { paths: answered, pathsFrom: "answered_turn" };
}

export async function routeOwnerFeedbackToAgent(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  now: Date;
  openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
}): Promise<AgentFeedbackRoute> {
  const feedback = input.assessment.agentFeedback ?? null;
  // The agent whose own turn preceded the owner's: the session's agent, or the conversation's.
  const agentId = input.capture.addressedAgentId ?? input.capture.conversation?.agentId ?? null;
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
    // The routed feedback itself is checked: its subject, its text, and that it is this agent's.
    const call = await runGovernedCaptureCall({
      context: input.context,
      call: {
        captureId: input.capture.captureId,
        runPrefix: "feedbackcheck",
        turnEventPrefix: "kfbc",
        stage: AGENT_FEEDBACK_CROSS_CHECK_TASK,
      },
      systemPrompt: agentFeedbackCrossCheckInstruction,
      catalogEntries: input.catalog.semanticCatalog.canonicalInstructions.entries,
      sourceRevision: input.catalog.sourceSnapshotId,
      request: async () =>
        agentFeedbackCrossCheckRequest({
          ownerText: input.capture.ownerTurn,
          precedingAgentTurn: input.capture.precedingAgentTurn,
          feedback,
        }),
    });
    if (call.status === "deferred") return { deferred: call.reason };
    if (call.status !== "assessed") return null;
    let verdict: "agree" | "disagree";
    try {
      verdict = parseAgentFeedbackCrossCheckResponse(call.value);
    } catch {
      return null;
    }
    if (verdict !== "agree") return null;
    const about = await feedbackPaths(root, {
      owner: `${input.capture.ownerTurn}\n${feedback.text}`,
      before: input.capture.precedingAgentTurn ?? "",
    });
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
          scope: { paths: about?.paths ?? [], actions: [] },
          ...(about?.pathsFrom === undefined ? {} : { pathsFrom: about.pathsFrom }),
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
    // The entry is written, so the capture settles here even when the notice cannot be: assessing
    // the turn again would also make it a rule. The entry itself shows in `lervo agent memory show`.
    await recordEffectNotice(root, {
      noticeId: `owner_feedback_memory:${input.capture.captureId}`,
      occurredAt: input.now.toISOString(),
      effect: "owner_feedback_to_agent_memory",
      targets: [agentId, recorded.itemId],
      reason: `Your correction "${feedback.subject}" became ${agentId}'s memory, not a rule for every agent${about === null ? "; the repository's files could not be listed, so no edit brings it" : ""}`,
      crossCheck: { reviewers: ["independent cross-check"], verdict: "agreed" },
      undo: `lervo agent memory promote ${recorded.itemId}`,
    }).catch(() => undefined);
    return { outcome: "agent_feedback" };
  } finally {
    await store.close();
  }
}
