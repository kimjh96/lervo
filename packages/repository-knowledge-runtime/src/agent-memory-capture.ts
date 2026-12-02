import { resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCaptureInstruction,
  agentMemoryCaptureRequest,
  agentMemoryCrossCheckInstruction,
  agentMemoryCrossCheckRequest,
  createAnchorChecker,
  parseAgentMemoryCaptureResponse,
  parseAgentMemoryCrossCheckResponse,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryCaptureInput,
  type AgentMemoryEntry,
  type AgentMemoryRef,
  type ProposedAgentMemory,
} from "@lervo/repository-knowledge";

import { cacheAgentMemoryAnchorStates, residentAnchors } from "./agent-memory-anchors.js";
import { checkAgentMemoryAgainstCanon } from "./agent-memory-canon.js";
import { settleTurnEffects } from "./agent-memory-effects.js";
import { scanRevertedResults } from "./agent-memory-reverts.js";
import { closeFulfilledCommitments, recordClosedPlanItem } from "./agent-memory-closure.js";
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
  resolveAgentMemoryWait,
} from "./agent-memory-refs.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "./agent-memory-store.js";
import { readAgentMemoryTurn, type AgentMemoryTurnRead } from "./agent-memory-turn.js";
import { createAnchorProbes } from "./anchor-probes.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import { readPlanLedger } from "./plan-ledger-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * ADR-0693 capture in the knowledge resident. Each queued agent turn is read from its own
 * transcript: plan items it closed become results without a provider; then one governed call
 * proposes entries and a second, independent call checks them against the same turn. Only an
 * entry the check agrees with, whose evidence Lervo verifies, is written. A turn that produced
 * none writes nothing. Then commitments whose `closesOn` fired become results.
 */
export const AGENT_MEMORY_CAPTURE_STAGE = "agent_memory_capture";
export const AGENT_MEMORY_CROSS_CHECK_STAGE = "agent_memory_cross_check";
const TURNS_PER_CYCLE = 2;
/** A turn held this often for its own failure is abandoned, and counted; a deferral never counts. */
const MAXIMUM_ATTEMPTS = 3;
/** How often entries' anchors are checked against the forge, the plan, and tags. */
const ANCHOR_INTERVAL_MS = 10 * 60_000;
const ANCHOR_STATE = ".lervo/state/knowledge/agent-memory";

export type AgentMemoryCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      captured: number;
      observed: number;
      closed: number;
      held: number;
      abandoned: number;
      /** Entries a check against the owner rules held back or released this cycle. */
      heldAgainstCanon: number;
      releasedByCanon: number;
      unreadable: number;
      expired: number;
    };

interface CycleTools {
  store: KnowledgeStoreStorage;
  checkEvidence: AgentMemoryEvidenceCheck;
  repository: string | null;
}

type TurnOutcome =
  | { status: "settled"; captured: number; observed: number }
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
    recordedAt: now.toISOString(),
  };
}

/** Writes the agreed proposals; an unverifiable one holds the turn, a refused one is dropped. */
async function recordAgreed(
  root: string,
  tools: CycleTools,
  turn: QueuedAgentMemoryTurn,
  agreed: readonly ProposedAgentMemory[],
  now: Date,
): Promise<{ captured: number; unverified: boolean }> {
  let captured = 0;
  let unverified = false;
  for (const proposal of agreed) {
    try {
      const recorded = await recordAgentMemory(tools.store, {
        entry: await entryOf(root, tools, turn, proposal, now),
        checkEvidence: tools.checkEvidence,
      });
      if (recorded.outcome === "recorded") captured += 1;
    } catch (error) {
      if (!(error instanceof AgentMemoryError)) throw error;
      if (error.code === "agent_memory_evidence_unverified") unverified = true;
    }
  }
  return { captured, unverified };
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
  const settled = async (captured: number, agreed: readonly ProposedAgentMemory[]) => {
    await settleTurnEffects({ store: tools.store, turn, read, agreed, root, now });
    return { status: "settled" as const, captured, observed };
  };
  if (read.reply.trim() === "") return settled(0, []);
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
  if (proposed.length === 0) return settled(0, []);
  const agreed = await crossCheck(context, turn, input, proposed);
  if (!Array.isArray(agreed))
    return { status: "held", reason: agreed.held, stopCycle: agreed.stopCycle };
  const recorded = await recordAgreed(root, tools, turn, agreed, now);
  if (recorded.unverified)
    return { status: "held", reason: "evidence_unverified", stopCycle: false };
  return settled(recorded.captured, agreed);
}

/** Whether anchors are due for a check, and marks this check when they are. */
async function anchorsDue(root: string, now: Date): Promise<boolean> {
  const state = (await readPrivate(resolve(root, ANCHOR_STATE, "closure.json"))) as {
    checkedAt?: unknown;
  } | null;
  const last = typeof state?.checkedAt === "string" ? Date.parse(state.checkedAt) : NaN;
  if (now.getTime() - last < ANCHOR_INTERVAL_MS) return false;
  await writePrivate(root, ANCHOR_STATE, "closure.json", { checkedAt: now.toISOString() });
  return true;
}

/** One resident cycle of agent memory capture and commitment closure. */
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
      observed: 0,
      closed: 0,
      held: 0,
      abandoned: 0,
      heldAgainstCanon: 0,
      releasedByCanon: 0,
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
        result.observed += outcome.observed;
      }
    }
    // ADR-0693, "Against canon": a provider that deferred a turn is not asked again this cycle.
    if (!deferred) {
      const canon = await checkAgentMemoryAgainstCanon(context, store);
      result.heldAgainstCanon = canon.held;
      result.releasedByCanon = canon.released;
    }
    if (await anchorsDue(root, now)) {
      // ADR-0693 decision 5: results the base branch reverted go to rest, and wake when restored.
      await scanRevertedResults({ store, root, now });
      // One check serves both: commitments close on it, and delivery marks stale entries from it.
      const anchors = residentAnchors((await readAgentMemory(store, null)).entries);
      if (anchors.length > 0) {
        const checkAnchors = createAnchorChecker({
          probes: createAnchorProbes({ repositoryRoot: root, readPlanLedger: readLedger }),
        });
        const states = await checkAnchors(anchors);
        await cacheAgentMemoryAnchorStates(root, states, now);
        result.closed = await closeFulfilledCommitments({
          storage: store,
          checkAnchors: async () => states,
          checkEvidence: tools.checkEvidence,
          now,
        });
      }
    }
    const idle =
      turns.length === 0 &&
      expired === 0 &&
      result.closed === 0 &&
      result.heldAgainstCanon + result.releasedByCanon === 0;
    return idle ? { status: "idle" } : { status: "completed", ...result };
  } finally {
    await store.close();
  }
}
