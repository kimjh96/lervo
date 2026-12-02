import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { type AgentMemoryTurnInput, type ProposedAgentMemory } from "@lervo/repository-knowledge";

import { checkAgentMemoryAnchors } from "./agent-memory-anchor-cycle.js";
import { checkAgentMemoryAgainstCanon } from "./agent-memory-canon.js";
import {
  crossCheckAgentMemory,
  fittingTurns,
  nextAgentMemoryBatch,
  proposeAgentMemory,
  type BatchHold,
} from "./agent-memory-batch.js";
import { riseAgentMemory } from "./agent-memory-rise.js";
import { settleTurnEffects } from "./agent-memory-effects.js";
import {
  observeClosedPlanItems,
  recordAgreed,
  type CaptureTools,
} from "./agent-memory-capture-record.js";
import { createAgentMemoryEvidenceCheck } from "./agent-memory-evidence.js";
import {
  abandonAgentMemoryTurn,
  holdAgentMemoryTurn,
  keepAgentMemoryProposals,
  listAgentMemoryTurns,
  removeAgentMemoryTurn,
  type AgentMemoryHoldReason,
  type QueuedAgentMemoryTurn,
} from "./agent-memory-queue.js";
import { originGitHubRepository } from "./agent-memory-refs.js";
import { readAgentMemory } from "./agent-memory-store.js";
import { readAgentMemoryTurn, type AgentMemoryTurnRead } from "./agent-memory-turn.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import { readPlanLedger } from "./plan-ledger-store.js";

/**
 * ADR-0693 capture in the knowledge resident. Each queued agent turn is read from its own
 * transcript: plan items it closed become results without a provider. Then one governed call
 * proposes entries from a batch of one agent's turns, and a second, independent call checks them
 * against the same turns. The calls may be cycles apart, so the proposals wait in the queue. Only
 * an entry the check agrees with, whose evidence Lervo verifies, is written. A turn that produced
 * none writes nothing. Then commitments whose `closesOn` fired become results.
 */
const BATCHES_PER_CYCLE = 4;
/** A turn held this often for its own failure is set aside, and counted; a deferral never counts. */
const MAXIMUM_ATTEMPTS = 3;

export type AgentMemoryCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      captured: number;
      /** Proposals not written because the agent's own entry says something later. */
      older: number;
      /** Promises not written because their turn ended over a day ago and nothing closes them. */
      oldPromises: number;
      observed: number;
      closed: number;
      held: number;
      abandoned: number;
      /** Entries a check against the owner rules held back or released this cycle. */
      heldAgainstCanon: number;
      releasedByCanon: number;
      /** Lessons that rose to a role or the repository this cycle. */
      rose: number;
      unreadable: number;
      /** Queue records that did not read, moved aside and kept. */
      setAside: number;
    };

/** One turn read from its transcript, with what a call is given of it. */
interface ReadTurn {
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  input: AgentMemoryTurnInput;
  /** Plan items the turn closed, written without a provider before any call. */
  observed: number;
}

type TurnOutcome =
  | { status: "settled"; captured: number; older: number; oldPromises: number; observed: number }
  | { status: "unreadable" }
  | { status: "held"; reason: AgentMemoryHoldReason };

interface BatchOutcome {
  outcomes: Map<QueuedAgentMemoryTurn, TurnOutcome>;
  /** A provider that deferred the batch is not asked again this cycle. */
  stopCycle: boolean;
}

/** The batch's readable turns; the others' outcomes are set. */
async function readBatch(
  context: InstructionCaptureContext,
  tools: CaptureTools,
  batch: readonly QueuedAgentMemoryTurn[],
  outcomes: BatchOutcome["outcomes"],
): Promise<ReadTurn[]> {
  const readable: ReadTurn[] = [];
  const planLedger = readPlanLedger(context.storage);
  for (const turn of batch) {
    const read = await readAgentMemoryTurn({
      root: context.storage.paths.repositoryRoot,
      turn,
      repository: tools.repository,
      planLedger,
    });
    if (read === null) {
      outcomes.set(turn, { status: "unreadable" });
      continue;
    }
    readable.push({
      turn,
      read,
      input: { prompt: read.prompt, reply: read.reply, turnEvidence: read.evidence },
      observed: await observeClosedPlanItems(tools, turn, read, context.now()),
    });
  }
  return readable;
}

/**
 * Settles a turn: writes what the check agreed with and, for ADR-0693 decisions 4 and 5, what
 * followed for the entries that reached the turn and the results its reverts undid.
 */
async function settleTurn(
  root: string,
  tools: CaptureTools,
  { turn, read, observed }: ReadTurn,
  agreed: readonly ProposedAgentMemory[],
  now: Date,
): Promise<TurnOutcome> {
  const recorded = await recordAgreed(root, tools, turn, agreed, now);
  if (recorded.unverified) return { status: "held", reason: "evidence_unverified" };
  await settleTurnEffects({ store: tools.store, turn, read, agreed, root, now });
  const { captured, older, oldPromises } = recorded;
  return { status: "settled", captured, older, oldPromises, observed };
}

/** Runs one call over a batch of one agent's turns: the cross-check of kept proposals, or new ones. */
async function captureBatch(
  context: InstructionCaptureContext,
  tools: CaptureTools,
  batch: readonly QueuedAgentMemoryTurn[],
): Promise<BatchOutcome> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const outcomes: BatchOutcome["outcomes"] = new Map();
  const settle = async (read: ReadTurn, agreed: readonly ProposedAgentMemory[]) => {
    outcomes.set(read.turn, await settleTurn(root, tools, read, agreed, now));
  };
  const hold = (turns: readonly ReadTurn[], { held, stopCycle }: BatchHold) => {
    for (const { turn } of turns) outcomes.set(turn, { status: "held", reason: held });
    return { outcomes, stopCycle };
  };
  const silent = ({ turn, read }: ReadTurn) =>
    turn.proposed === undefined && read.reply.trim() === "";
  const readable = await readBatch(context, tools, batch, outcomes);
  for (const turn of readable.filter(silent)) await settle(turn, []);
  const asked = fittingTurns(readable.filter((turn) => !silent(turn)));
  if (asked.length === 0) return { outcomes, stopCycle: false };
  const turns = asked.map(({ turn }) => turn);
  const inputs = asked.map(({ input }) => input);
  if (turns[0]!.proposed !== undefined) {
    const proposed = turns.map((turn) => turn.proposed ?? []);
    const agreed = await crossCheckAgentMemory(context, turns, inputs, proposed);
    if (!Array.isArray(agreed)) return hold(asked, agreed);
    for (const [index, turn] of asked.entries()) {
      await settle(turn, agreed[index]!);
      // A newer turn is not written past an older one that waits.
      if (outcomes.get(turn.turn)?.status === "held") break;
    }
    return { outcomes, stopCycle: false };
  }
  const existing = (await readAgentMemory(tools.store, turns[0]!.agentId)).entries;
  const subjects = existing.map((stored) => stored.entry.subject).slice(0, 64);
  const proposed = await proposeAgentMemory(context, turns, inputs, subjects);
  if (!Array.isArray(proposed)) return hold(asked, proposed);
  for (const [index, turn] of asked.entries())
    if (proposed[index]!.length === 0) await settle(turn, []);
    else await keepAgentMemoryProposals(root, turn.turn, proposed[index]!);
  return { outcomes, stopCycle: false };
}

/** Applies what a batch came to: a settled turn leaves the queue, and a held one waits or ends. */
async function applyOutcomes(
  root: string,
  outcomes: BatchOutcome["outcomes"],
  result: {
    captured: number;
    older: number;
    oldPromises: number;
    observed: number;
    held: number;
    abandoned: number;
    unreadable: number;
  },
  now: Date,
): Promise<void> {
  for (const [turn, outcome] of outcomes) {
    if (outcome.status === "held") {
      const attempts =
        (turn.held?.attempts ?? 0) + (outcome.reason === "provider_deferred" ? 0 : 1);
      if (attempts >= MAXIMUM_ATTEMPTS) {
        await abandonAgentMemoryTurn(root, turn.contextEventId);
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
      result.oldPromises += outcome.oldPromises;
      result.observed += outcome.observed;
    }
  }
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
    const { turns, setAside } = await listAgentMemoryTurns(root);
    const readLedger = () => readPlanLedger(context.storage);
    const tools: CaptureTools = {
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
      oldPromises: 0,
      observed: 0,
      closed: 0,
      held: 0,
      abandoned: 0,
      heldAgainstCanon: 0,
      releasedByCanon: 0,
      rose: 0,
      unreadable: 0,
      setAside,
    };
    let deferred = false;
    // A turn held for its own failure waits for the next cycle, and so do its agent's newer turns:
    // written first, what they say would be replaced by what the older turn says.
    const waiting = new Set<string>();
    for (let batches = 0; batches < BATCHES_PER_CYCLE && !deferred; batches += 1) {
      const listed = await listAgentMemoryTurns(root);
      result.setAside += listed.setAside;
      const batch = nextAgentMemoryBatch(listed.turns.filter((turn) => !waiting.has(turn.agentId)));
      if (batch.length === 0) break;
      const { outcomes, stopCycle } = await captureBatch(context, tools, batch);
      await applyOutcomes(root, outcomes, result, now);
      for (const [turn, outcome] of outcomes)
        if (outcome.status === "held") waiting.add(turn.agentId);
      deferred = stopCycle;
    }
    // ADR-0693, "Against canon": a provider that deferred a turn is not asked again this cycle.
    if (!deferred) {
      const canon = await checkAgentMemoryAgainstCanon(context, store);
      result.heldAgainstCanon = canon.held;
      result.releasedByCanon = canon.released;
    }
    result.closed = await checkAgentMemoryAnchors({
      root,
      store,
      readPlanLedger: readLedger,
      checkEvidence: tools.checkEvidence,
      now,
    });
    // ADR-0693 decision 8: team levels and growth, every 6 hours, unless the provider deferred.
    if (!deferred)
      result.rose = (await riseAgentMemory(context, store).catch(() => ({ rose: 0 }))).rose;
    const idle =
      turns.length === 0 &&
      result.setAside === 0 &&
      result.closed === 0 &&
      result.rose === 0 &&
      result.heldAgainstCanon + result.releasedByCanon === 0;
    return idle ? { status: "idle" } : { status: "completed", ...result };
  } finally {
    await store.close();
  }
}
