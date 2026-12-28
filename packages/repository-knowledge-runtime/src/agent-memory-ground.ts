import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryDormancy, AgentMemoryGroundVerdict } from "@lervo/repository-knowledge";

import { baseRef, git } from "./agent-memory-git.js";
import { askAboutGround, type GroundAsked } from "./agent-memory-ground-ask.js";
import { memoryGroundMaterial } from "./agent-memory-ground-material.js";
import {
  readMemoryGroundState,
  writeMemoryGroundState,
  type EffectNotice,
  type MemoryGroundState,
  type TrackedMemory,
} from "./agent-memory-ground-state.js";
import { findWorkIn, trackMemoryGround, type FindWork } from "./agent-memory-ground-track.js";
import { readGroundTree, type GroundTree } from "./agent-memory-ground-tree.js";
import { readLastReached } from "./agent-memory-reached.js";
import { failedOnceMore, waitsToRetry } from "./agent-memory-retry.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { PASS_MILLISECONDS, restBeforeNextCall, waitUnlessStopped } from "./beside-cycles-pace.js";
import { KNOWLEDGE_FOREGROUND_YIELD } from "./foreground-share.js";
import type {
  GovernedCallDeferral,
  InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readWorkLedger } from "./work-record-store.js";

/**
 * An entry no line of whose files carries a name it uses opens each time any byte of them changes,
 * which says little, so it is judged at most this often.
 */
const COARSE_REST_MILLISECONDS = 7 * 24 * 3_600_000;

export type AgentMemoryGroundEnd =
  /** The repository has no branch that work lands on, so nothing says what an entry rests on now. */
  "no_base" | "none_due" | "time_spent" | "deferred" | "stopped";

export interface AgentMemoryGroundResult {
  /** Provider calls that ran, whatever they gave. */
  calls: number;
  /** Entries this pass settled on their ground as it stands: kept in delivery, or put to rest. */
  kept: number;
  rested: number;
  /** Those of `kept` whose material settled nothing, and whose named evidence was not in it. */
  unsure: number;
  unproven: number;
  /** Entries whose judgment did not finish; each is asked about again after a growing wait. */
  failed: number;
  /** Times a call was refused because another background call ran, and was asked again. */
  noGap: number;
  /** Entries still due a judgment when the pass ended. */
  due: number;
  ended: AgentMemoryGroundEnd;
  deferral: GovernedCallDeferral | null;
}

interface GroundPass {
  context: InstructionCaptureContext;
  store: KnowledgeStoreStorage;
  root: string;
  state: MemoryGroundState;
  tree: GroundTree;
  findWork: FindWork;
  startedAt: Date;
  result: AgentMemoryGroundResult;
}

/** An entry a judgment can take out of delivery; a commitment ends by what it closes on. */
function delivered({ entry }: StoredAgentMemory): boolean {
  return (
    (entry.dormant ?? null) === null &&
    (entry.heldAgainstCanon ?? null) === null &&
    entry.kind !== "commitment"
  );
}

function isDue(tracked: TrackedMemory, now: Date): boolean {
  const { open, failed, ground, judgedAt } = tracked;
  if (!open || waitsToRetry(failed, now)) return false;
  const rests = ground.coarse && judgedAt !== undefined;
  return !rests || now.getTime() - Date.parse(judgedAt) >= COARSE_REST_MILLISECONDS;
}

function settle(state: MemoryGroundState, itemId: string, now: Date): void {
  const { words, ground } = state.items[itemId]!;
  state.items[itemId] = { words, ground, open: false, judgedAt: now.toISOString() };
}

type OutOfDate = Extract<AgentMemoryGroundVerdict, { shown: unknown }>;

function notice(
  stored: StoredAgentMemory,
  { verdict, shown }: OutOfDate,
  at: string,
): EffectNotice {
  const { subject } = stored.entry;
  return {
    noticeId: `agent_memory_dormant:${stored.itemId}:outdated:${at}`,
    occurredAt: at,
    effect: "agent_memory_dormant",
    targets: [stored.itemId, shown.in],
    reason:
      verdict === "changed"
        ? `${shown.in} shows that something "${subject}" states is no longer so, so it is no longer delivered`
        : `"${subject}" only reports work that ended, as ${shown.in} shows, so it is no longer delivered`,
    crossCheck: { reviewers: ["two separate judgments of its ground"], verdict: "agreed" },
    undo: `its agent records "${subject}" again`,
  };
}

/** Puts an entry to rest, onto the version that was judged only. */
async function rest(pass: GroundPass, stored: StoredAgentMemory, found: OutOfDate): Promise<void> {
  const { state, result, context, root } = pass;
  const now = context.now();
  const at = now.toISOString();
  const dormant: AgentMemoryDormancy = { reason: "outdated", ...found, at };
  try {
    await recordAgentMemory(pass.store, {
      entry: { ...stored.entry, dormant, recordedAt: at },
      // Its evidence was checked when it was written; what it rests on is what moved.
      checkEvidence: async () => ({ verdict: "verified" }),
      expectedContentHash: stored.contentHash,
    });
  } catch (error) {
    if (!(error instanceof AgentMemoryError)) throw error;
    // A version written meanwhile is looked at on its own from the next pass.
    if (error.code === "agent_memory_superseded") delete state.items[stored.itemId];
    else fail(pass, stored.itemId);
    return;
  }
  state.rested[stored.itemId] = state.items[stored.itemId]!.words;
  delete state.items[stored.itemId];
  result.rested += 1;
  const told = notice(stored, found, at);
  await recordEffectNotice(root, told).catch(() => state.pendingNotices.push(told));
}

function fail({ state, result, context }: GroundPass, itemId: string): void {
  const tracked = state.items[itemId]!;
  tracked.failed = failedOnceMore(tracked.failed, context.now());
  result.failed += 1;
}

/**
 * Takes one verdict in; returns whether the entry is asked about again now. One judgment that an
 * entry is out of date only raises the doubt: a second, asked separately, has to agree.
 */
async function takeVerdict(
  pass: GroundPass,
  stored: StoredAgentMemory,
  verdict: AgentMemoryGroundVerdict,
): Promise<boolean> {
  const { state, result, context } = pass;
  if ("shown" in verdict) {
    const tracked = state.items[stored.itemId]!;
    if (tracked.doubted !== true) {
      tracked.doubted = true;
      delete tracked.failed;
      return true;
    }
    await rest(pass, stored, verdict);
    return false;
  }
  settle(state, stored.itemId, context.now());
  result.kept += 1;
  if (verdict.verdict === "unsure") result.unsure += 1;
  if (verdict.verdict === "unproven") result.unproven += 1;
  return false;
}

/** Why no further call may start, or null when one may. */
function endBeforeCall(
  { context, startedAt }: GroundPass,
  due: number,
): AgentMemoryGroundEnd | null {
  if (context.signal.aborted) return "stopped";
  if (due === 0) return "none_due";
  const spent = context.now().getTime() - startedAt.getTime() >= PASS_MILLISECONDS;
  return spent ? "time_spent" : null;
}

/** Takes in how one call ended; the rest it asks for, or null when no call may follow it. */
async function takeAnswer(
  pass: GroundPass,
  due: StoredAgentMemory[],
  asked: GroundAsked,
): Promise<number | null> {
  const { result } = pass;
  const stored = due[0]!;
  if (asked.status === "stopped") return 0;
  if (asked.status === "deferred") {
    if (asked.reason === KNOWLEDGE_FOREGROUND_YIELD) {
      result.noGap += 1;
      return restBeforeNextCall("no_gap", 0);
    }
    result.deferral = asked.reason;
    return null;
  }
  result.calls += 1;
  if (asked.status === "unanswered") {
    fail(pass, stored.itemId);
    due.shift();
    return restBeforeNextCall("unanswered", asked.answeredIn);
  }
  if (!(await takeVerdict(pass, stored, asked.verdict))) due.shift();
  return restBeforeNextCall("answered", asked.answeredIn);
}

/** The entries to judge, the one that reached a session last first. */
async function dueEntries(
  pass: Omit<GroundPass, "result">,
  entries: readonly StoredAgentMemory[],
): Promise<StoredAgentMemory[]> {
  const { root, store, state, tree, findWork, startedAt } = pass;
  const reached = await readLastReached(root, store, new Set(entries.map((item) => item.itemId)));
  // An entry that reached nobody misled nobody, so it waits until it does.
  const given = entries.filter((stored) => delivered(stored) && reached.has(stored.itemId));
  await trackMemoryGround({ root, state, entries: given, tree, findWork });
  const last = ({ itemId }: StoredAgentMemory) => Date.parse(reached.get(itemId)!);
  return given
    .filter(({ itemId }) => isDue(state.items[itemId]!, startedAt))
    .sort((left, right) => last(right) - last(left));
}

/**
 * ADR-1071: judges again each delivered entry whose ground moved since it was written or last
 * judged, and puts to rest one that is out of date. It runs beside the resident's full cycles, one
 * call after another. Ended work or a changed file alone rests nothing: a lesson often outlives
 * both. The state is written after every answer, so a pass cut short loses at most one.
 */
export async function judgeMemoryGround(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void> = waitUnlessStopped,
): Promise<AgentMemoryGroundResult> {
  const root = context.storage.paths.repositoryRoot;
  const startedAt = context.now();
  const result: AgentMemoryGroundResult = {
    calls: 0,
    kept: 0,
    rested: 0,
    unsure: 0,
    unproven: 0,
    failed: 0,
    noGap: 0,
    due: 0,
    ended: "no_base",
    deferral: null,
  };
  const base = await baseRef(root);
  if (base === null) return result;
  const tip = await git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  if (!tip.ok) throw new Error("agent_memory_ground_base_unread");
  const tree = await readGroundTree(root, tip.out.trim());
  const state = await readMemoryGroundState(root);
  const pending = state.pendingNotices;
  state.pendingNotices = [];
  for (const told of pending)
    await recordEffectNotice(root, told).catch(() => state.pendingNotices.push(told));
  const findWork = findWorkIn(readWorkLedger(context.storage));
  const pass: GroundPass = { context, store, root, state, tree, findWork, startedAt, result };
  const { entries } = await readAgentMemory(store, null);
  const known = new Set(entries.map(({ itemId }) => itemId));
  for (const itemId of Object.keys(state.rested))
    if (!known.has(itemId)) delete state.rested[itemId];
  const due = await dueEntries(pass, entries);
  await writeMemoryGroundState(root, state);
  let ended = endBeforeCall(pass, due.length);
  while (ended === null) {
    const stored = due[0]!;
    const material = await memoryGroundMaterial(root, tree, findWork, stored);
    const asking = state.items[stored.itemId]!.doubted === true ? "second" : "first";
    const asked = await askAboutGround(context, material, { tip: tree.tip, asking });
    const restFor = await takeAnswer(pass, due, asked);
    if (asked.status === "judged" || asked.status === "unanswered")
      await writeMemoryGroundState(root, state);
    if (restFor === null) {
      ended = "deferred";
      break;
    }
    if (due.length > 0 && restFor > 0) await wait(restFor, context.signal);
    ended = endBeforeCall(pass, due.length);
  }
  return { ...result, due: due.length, ended };
}
