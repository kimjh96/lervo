// What agent memory capture writes (ADR-0693): the entries the independent check agreed with, their
// references resolved and evidence verified, and the plan items a turn closed.
import {
  agentMemoryItemId,
  agentMemorySaidAt,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryRef,
  type ProposedAgentMemory,
} from "@lervo/repository-knowledge";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { recordClosedPlanItem } from "./agent-memory-closure.js";
import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import {
  agentMemoryAnchorOf,
  agentMemoryEvidenceOf,
  resolveAgentMemoryRefs,
  resolveAgentMemoryWait,
} from "./agent-memory-refs.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "./agent-memory-store.js";
import type { AgentMemoryTurnRead } from "./agent-memory-turn.js";
import { CAPTURED_WAKE_WINDOW_MS } from "./captured-commitment-wake.js";

export interface CaptureTools {
  store: KnowledgeStoreStorage;
  checkEvidence: AgentMemoryEvidenceCheck;
  repository: string | null;
}

function refsOf(values: readonly string[]): AgentMemoryRef[] {
  return values.flatMap((value) => {
    const ref = parseAgentMemoryRef(value);
    return ref === null ? [] : [ref];
  });
}

/** The entry an agreed proposal becomes, its references resolved against the checkout. */
async function entryOf(
  root: string,
  tools: CaptureTools,
  turn: QueuedAgentMemoryTurn,
  proposal: ProposedAgentMemory,
  now: Date,
): Promise<AgentMemoryEntry> {
  const repository = async () => tools.repository;
  const resolve = (values: readonly string[]) =>
    resolveAgentMemoryRefs(root, refsOf(values), repository);
  const anchorable = (values: readonly string[]) =>
    values.filter((value) => !value.startsWith("commit:"));
  return {
    schemaVersion: 1,
    agentId: turn.agentId,
    workspaceId: turn.workspaceId,
    subject: proposal.subject,
    kind: proposal.kind,
    text: proposal.text,
    scope: { paths: [], actions: [] },
    source: {
      origin: "turn_capture",
      sessionDigest: turn.providerSessionDigest,
      workDigest: sha256(turn.contextEventId),
      evidence: (await resolve(proposal.evidence)).map(agentMemoryEvidenceOf),
    },
    anchors: (await resolve(anchorable(proposal.anchors))).map(agentMemoryAnchorOf),
    closesOn:
      proposal.kind === "commitment"
        ? (await resolve(anchorable(proposal.closesOn))).map(agentMemoryAnchorOf)
        : [],
    waitsOn:
      proposal.kind === "commitment" && proposal.waitsOn !== ""
        ? await resolveAgentMemoryWait(root, proposal.waitsOn, {
            // The turn's start: an answer or review that arrives during the turn ends the wait.
            since: turn.startedAt,
            conversationId: turn.workspaceId,
            repository,
          })
        : null,
    level: "agent",
    turnEndedAt: turn.enqueuedAt,
    recordedAt: now.toISOString(),
  };
}

/** Whether the agent's own entry on the subject says something later than `turn` did. */
async function saidLater(
  tools: CaptureTools,
  turn: QueuedAgentMemoryTurn,
  subject: string,
): Promise<boolean> {
  // By item, because a lesson that rose from the agent's entry names the same agent and subject.
  const itemId = agentMemoryItemId(turn.agentId, subject);
  const { entries } = await readAgentMemory(tools.store, turn.agentId);
  const current = entries.find((stored) => stored.itemId === itemId);
  return current !== undefined && agentMemorySaidAt(current.entry) > Date.parse(turn.enqueuedAt);
}

/**
 * Whether the proposal is a promise from a turn too old to wake anyone, with nothing that can close
 * it: open, it would only refuse its agent's turn ends, for work that may be long done.
 */
function oldPromise(turn: QueuedAgentMemoryTurn, entry: AgentMemoryEntry, now: Date): boolean {
  return (
    entry.kind === "commitment" &&
    entry.closesOn.length === 0 &&
    now.getTime() - Date.parse(turn.enqueuedAt) >= CAPTURED_WAKE_WINDOW_MS
  );
}

/** What came of a turn's agreed proposals; what was left out is counted, never dropped silently. */
export interface RecordedProposals {
  captured: number;
  /** Not written: the agent's own entry on the subject says something later. */
  older: number;
  /** Not written: a promise over a day old that nothing can close. */
  oldPromises: number;
  unverified: boolean;
}

/**
 * Writes the agreed proposals; an unverifiable one holds the turn, a refused one is dropped. One on
 * a subject whose entry is newer than the turn is not written: turns can wait long, and the agent
 * may have recorded, finished, or withdrawn it meanwhile.
 */
export async function recordAgreed(
  root: string,
  tools: CaptureTools,
  turn: QueuedAgentMemoryTurn,
  agreed: readonly ProposedAgentMemory[],
  now: Date,
): Promise<RecordedProposals> {
  const result: RecordedProposals = { captured: 0, older: 0, oldPromises: 0, unverified: false };
  for (const proposal of agreed) {
    if (await saidLater(tools, turn, proposal.subject)) {
      result.older += 1;
      continue;
    }
    const entry = await entryOf(root, tools, turn, proposal, now);
    if (oldPromise(turn, entry, now)) {
      result.oldPromises += 1;
      continue;
    }
    try {
      const recorded = await recordAgentMemory(tools.store, {
        entry,
        checkEvidence: tools.checkEvidence,
      });
      if (recorded.outcome === "recorded") result.captured += 1;
    } catch (error) {
      if (!(error instanceof AgentMemoryError)) throw error;
      if (error.code === "agent_memory_evidence_unverified") result.unverified = true;
    }
  }
  return result;
}

export async function observeClosedPlanItems(
  tools: CaptureTools,
  turn: QueuedAgentMemoryTurn,
  read: AgentMemoryTurnRead,
  now: Date,
): Promise<number> {
  let observed = 0;
  for (const item of read.closedPlanItems) {
    const recorded = await recordClosedPlanItem({
      storage: tools.store,
      agentId: turn.agentId,
      workspaceId: turn.workspaceId,
      sessionDigest: turn.providerSessionDigest,
      item,
      checkEvidence: tools.checkEvidence,
      now,
    }).catch((error: unknown) => {
      if (error instanceof AgentMemoryError) return false;
      throw error;
    });
    if (recorded) observed += 1;
  }
  return observed;
}
