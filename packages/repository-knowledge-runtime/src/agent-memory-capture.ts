import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCaptureInstruction,
  agentMemoryCaptureRequest,
  agentMemoryCrossCheckInstruction,
  agentMemoryCrossCheckRequest,
  agentMemoryItemId,
  agentMemorySaidAt,
  parseAgentMemoryCaptureResponse,
  parseAgentMemoryCrossCheckResponse,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryCaptureInput,
  type AgentMemoryEntry,
  type AgentMemoryRef,
  type ProposedAgentMemory,
} from "@lervo/repository-knowledge";

import { checkAgentMemoryAnchors } from "./agent-memory-anchor-cycle.js";
import { checkAgentMemoryAgainstCanon } from "./agent-memory-canon.js";
import { riseAgentMemory } from "./agent-memory-rise.js";
import { settleTurnEffects } from "./agent-memory-effects.js";
import { recordClosedPlanItem } from "./agent-memory-closure.js";
import { createAgentMemoryEvidenceCheck } from "./agent-memory-evidence.js";
import {
  holdAgentMemoryTurn,
  listAgentMemoryTurns,
  removeAgentMemoryTurn,
  type AgentMemoryHoldReason,
  type QueuedAgentMemoryTurn,
} from "./agent-memory-queue.js";
import {
  agentMemoryAnchorOf,
  agentMemoryEvidenceOf,
  originGitHubRepository,
  resolveAgentMemoryRefs,
} from "./agent-memory-refs.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "./agent-memory-store.js";
import { readAgentMemoryTurn, type AgentMemoryTurnRead } from "./agent-memory-turn.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import { readPlanLedger } from "./plan-ledger-store.js";

/**
 * ADR-0693 capture in the knowledge resident. Each queued agent turn is read from its own
 * transcript: plan items it closed become results without a provider; then one governed call
 * proposes entries and a second, independent call checks them against the same turn. Only an
 * entry the check agrees with, whose evidence Lervo verifies, is written. A turn that produced
 * none writes nothing.
 */
export const AGENT_MEMORY_CAPTURE_STAGE = "agent_memory_capture";
export const AGENT_MEMORY_CROSS_CHECK_STAGE = "agent_memory_cross_check";
const TURNS_PER_CYCLE = 2;
/** A turn held this often for its own failure is abandoned, and counted; a deferral never counts. */
const MAXIMUM_ATTEMPTS = 3;

export type AgentMemoryCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      captured: number;
      /** Proposals not written because the agent's own entry says something later. */
      older: number;
      observed: number;
      held: number;
      abandoned: number;
      /** Entries a check against the owner rules held back or released this cycle. */
      heldAgainstCanon: number;
      releasedByCanon: number;
      /** Lessons that rose to a role or the repository this cycle. */
      rose: number;
      unreadable: number;
      expired: number;
    };

interface CycleTools {
  store: KnowledgeStoreStorage;
  checkEvidence: AgentMemoryEvidenceCheck;
  repository: string | null;
}

type TurnOutcome =
  | { status: "settled"; captured: number; older: number; observed: number }
  | { status: "unreadable" }
  | { status: "held"; reason: AgentMemoryHoldReason; stopCycle: boolean };

function callIdentity(turn: QueuedAgentMemoryTurn, stage: string, prefix: string) {
  const suffix = sha256(`${stage}\0${turn.contextEventId}`).slice(7, 31);
  return { captureId: `kcap_${suffix}`, runPrefix: prefix, turnEventPrefix: "kmem", stage };
}

/** Proposals the capture call returned, or why it did not. */
async function propose(
  context: InstructionCaptureContext,
  turn: QueuedAgentMemoryTurn,
  input: AgentMemoryCaptureInput,
): Promise<ProposedAgentMemory[] | { held: AgentMemoryHoldReason; stopCycle: boolean }> {
  const call = await runGovernedCaptureCall({
    context,
    call: callIdentity(turn, AGENT_MEMORY_CAPTURE_STAGE, "memcapture"),
    systemPrompt: agentMemoryCaptureInstruction,
    catalogEntries: [],
    sourceRevision: turn.revisionAfter ?? "unrevisioned",
    request: async () => agentMemoryCaptureRequest(input),
  });
  if (call.status === "deferred") return { held: "provider_deferred", stopCycle: true };
  if (call.status === "failed") return { held: "capture_failed", stopCycle: false };
  try {
    return parseAgentMemoryCaptureResponse(call.value);
  } catch {
    return { held: "capture_failed", stopCycle: false };
  }
}

/** The proposals the independent check agreed with, or why it could not settle them. */
async function crossCheck(
  context: InstructionCaptureContext,
  turn: QueuedAgentMemoryTurn,
  input: AgentMemoryCaptureInput,
  proposed: readonly ProposedAgentMemory[],
): Promise<ProposedAgentMemory[] | { held: AgentMemoryHoldReason; stopCycle: boolean }> {
  const call = await runGovernedCaptureCall({
    context,
    call: callIdentity(turn, AGENT_MEMORY_CROSS_CHECK_STAGE, "memcheck"),
    systemPrompt: agentMemoryCrossCheckInstruction,
    catalogEntries: [],
    sourceRevision: turn.revisionAfter ?? "unrevisioned",
    request: async () => agentMemoryCrossCheckRequest({ ...input, proposed }),
  });
  if (call.status === "deferred") return { held: "provider_deferred", stopCycle: true };
  if (call.status === "failed") return { held: "cross_check_failed", stopCycle: false };
  try {
    const agreed = parseAgentMemoryCrossCheckResponse(call.value, proposed.length);
    return proposed.filter((_, index) => agreed.has(index));
  } catch {
    return { held: "cross_check_unsettled", stopCycle: false };
  }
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
  tools: CycleTools,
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
    closesOn: [],
    level: "agent",
    turnEndedAt: turn.enqueuedAt,
    recordedAt: now.toISOString(),
  };
}

/** Whether the agent's own entry on the subject says something later than `turn` did. */
async function saidLater(
  tools: CycleTools,
  turn: QueuedAgentMemoryTurn,
  subject: string,
): Promise<boolean> {
  // By item, because a lesson that rose from the agent's entry names the same agent and subject.
  const itemId = agentMemoryItemId(turn.agentId, subject);
  const { entries } = await readAgentMemory(tools.store, turn.agentId);
  const current = entries.find((stored) => stored.itemId === itemId);
  return current !== undefined && agentMemorySaidAt(current.entry) > Date.parse(turn.enqueuedAt);
}

/** What came of a turn's agreed proposals; what was left out is counted, never dropped silently. */
interface RecordedProposals {
  captured: number;
  /** Not written: the agent's own entry on the subject says something later. */
  older: number;
  unverified: boolean;
}

/**
 * Writes the agreed proposals; an unverifiable one holds the turn, a refused one is dropped. One on
 * a subject whose entry is newer than the turn is not written: a turn can wait long.
 */
async function recordAgreed(
  root: string,
  tools: CycleTools,
  turn: QueuedAgentMemoryTurn,
  agreed: readonly ProposedAgentMemory[],
  now: Date,
): Promise<RecordedProposals> {
  const result: RecordedProposals = { captured: 0, older: 0, unverified: false };
  for (const proposal of agreed) {
    if (await saidLater(tools, turn, proposal.subject)) {
      result.older += 1;
      continue;
    }
    try {
      const recorded = await recordAgentMemory(tools.store, {
        entry: await entryOf(root, tools, turn, proposal, now),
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

async function observeClosedPlanItems(
  tools: CycleTools,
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

async function captureTurn(
  context: InstructionCaptureContext,
  tools: CycleTools,
  turn: QueuedAgentMemoryTurn,
): Promise<TurnOutcome> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const read = await readAgentMemoryTurn({
    root,
    turn,
    repository: tools.repository,
    planLedger: readPlanLedger(context.storage),
  });
  if (read === null) return { status: "unreadable" };
  const observed = await observeClosedPlanItems(tools, turn, read, now);
  // ADR-0693 decisions 4 and 5: what followed for the entries that reached the turn, and the
  // results its reverts undid, once the turn's own entries are written.
  const settled = async (
    { captured, older }: Pick<RecordedProposals, "captured" | "older">,
    agreed: readonly ProposedAgentMemory[],
  ) => {
    await settleTurnEffects({ store: tools.store, turn, read, agreed, root, now });
    return { status: "settled" as const, captured, older, observed };
  };
  if (read.reply.trim() === "") return settled({ captured: 0, older: 0 }, []);
  const existing = (await readAgentMemory(tools.store, turn.agentId)).entries;
  const input: AgentMemoryCaptureInput = {
    prompt: read.prompt,
    reply: read.reply,
    turnEvidence: read.evidence,
    existingSubjects: existing.map((stored) => stored.entry.subject).slice(0, 64),
  };
  const proposed = await propose(context, turn, input);
  if (!Array.isArray(proposed))
    return { status: "held", reason: proposed.held, stopCycle: proposed.stopCycle };
  if (proposed.length === 0) return settled({ captured: 0, older: 0 }, []);
  const agreed = await crossCheck(context, turn, input, proposed);
  if (!Array.isArray(agreed))
    return { status: "held", reason: agreed.held, stopCycle: agreed.stopCycle };
  const recorded = await recordAgreed(root, tools, turn, agreed, now);
  if (recorded.unverified)
    return { status: "held", reason: "evidence_unverified", stopCycle: false };
  return settled(recorded, agreed);
}

/** One resident cycle of agent memory capture. */
export async function runAgentMemoryCycle(
  context: InstructionCaptureContext,
  options: { openStore?: (root: string) => Promise<KnowledgeStoreStorage> } = {},
): Promise<AgentMemoryCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const store = await (options.openStore ?? openKnowledgeStoreStorage)(root);
  try {
    if (!agentMemoryWritable(store)) return { status: "unavailable" };
    const now = context.now();
    const { turns, expired } = await listAgentMemoryTurns(root, now);
    const readLedger = () => readPlanLedger(context.storage);
    const tools: CycleTools = {
      store,
      checkEvidence: createAgentMemoryEvidenceCheck({
        repositoryRoot: root,
        readPlanLedger: readLedger,
      }),
      repository: await originGitHubRepository(root),
    };
    const result = {
      captured: 0,
      older: 0,
      observed: 0,
      held: 0,
      abandoned: 0,
      heldAgainstCanon: 0,
      releasedByCanon: 0,
      rose: 0,
      unreadable: 0,
      expired,
    };
    let deferred = false;
    for (const turn of turns.slice(0, TURNS_PER_CYCLE)) {
      const outcome = await captureTurn(context, tools, turn);
      if (outcome.status === "held") {
        if (outcome.stopCycle) {
          await holdAgentMemoryTurn(root, turn, outcome.reason, now);
          result.held += 1;
          deferred = true;
          break;
        }
        if ((turn.held?.attempts ?? 0) + 1 >= MAXIMUM_ATTEMPTS) {
          await removeAgentMemoryTurn(root, turn.contextEventId);
          result.abandoned += 1;
        } else {
          await holdAgentMemoryTurn(root, turn, outcome.reason, now);
          result.held += 1;
        }
        continue;
      }
      await removeAgentMemoryTurn(root, turn.contextEventId);
      if (outcome.status === "unreadable") result.unreadable += 1;
      else {
        result.captured += outcome.captured;
        result.older += outcome.older;
        result.observed += outcome.observed;
      }
    }
    // ADR-0693, "Against canon": a provider that deferred a turn is not asked again this cycle.
    if (!deferred) {
      const canon = await checkAgentMemoryAgainstCanon(context, store);
      result.heldAgainstCanon = canon.held;
      result.releasedByCanon = canon.released;
    }
    await checkAgentMemoryAnchors({ root, store, readPlanLedger: readLedger, now });
    // ADR-0693 decision 8: team levels and growth, every 6 hours, unless the provider deferred.
    if (!deferred)
      result.rose = (await riseAgentMemory(context, store).catch(() => ({ rose: 0 }))).rose;
    const idle =
      turns.length === 0 &&
      expired === 0 &&
      result.rose === 0 &&
      result.heldAgainstCanon + result.releasedByCanon === 0;
    return idle ? { status: "idle" } : { status: "completed", ...result };
  } finally {
    await store.close();
  }
}
