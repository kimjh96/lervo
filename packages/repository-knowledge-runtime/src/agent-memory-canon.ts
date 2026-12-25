import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCanonInstruction,
  agentMemoryCanonRequest,
  agentMemoryCanonRuleParts,
  parseAgentMemoryCanonResponse,
  sha256,
  type AgentMemoryCanonRule,
  type AgentMemoryCanonVerdict,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import {
  agentMemoryCanonDue,
  noteAgentMemoryCanonFailure,
  type AgentMemoryCanonDue,
} from "./agent-memory-canon-due.js";
import { readLastReached } from "./agent-memory-reached.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import {
  agentMemoryCanonHeld,
  agentMemoryCanonKey,
  agentMemoryCanonMissing,
  agentMemoryCanonRuleKey,
  noteAgentMemoryCanonAgainst,
  noteAgentMemoryCanonConsistent,
  noteAgentMemoryCanonRules,
  readAgentMemoryCanonState,
  writeAgentMemoryCanonState,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import { upgradeWaiting } from "./upgrade-preemption.js";

/**
 * ADR-0693 decision 3, "Against canon", in the knowledge resident. Every entry, whatever its kind,
 * is judged alone, once against each owner rule in force; a rule change asks only about the
 * changed rule. A contradicted entry gets a new version that holds it back from
 * delivery, naming the rules; one a rule change made consistent is released the same way. A check
 * that could not finish is never passed: it is recorded, retried after a growing wait so it cannot
 * starve the other entries, and the entry is delivered marked unchecked until a check settles it.
 */
export const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
/** Two entries against a rule set of four parts, the longest one measured (ADR-0925). */
const CALLS_PER_CYCLE = 8;
/** No call starts later than this into the check: every repository's cycle waits for this one. */
const CHECK_MILLISECONDS = 5 * 60_000;

/** Why the check asked nothing more this cycle. */
export type AgentMemoryCanonEnd =
  | "none_due"
  | "calls_spent"
  | "time_spent"
  | "deferred"
  /** The resident stops, or this host no longer owns the cycle. */
  | "cycle_aborted"
  /** An upgrade waits for the host, which gives up after 15 minutes (ADR-0574). */
  | "upgrade_waiting";

export interface AgentMemoryCanonResult {
  /** Entries this cycle settled against every rule in force. */
  checked: number;
  held: number;
  released: number;
  failed: number;
  /** Provider calls that ran, whatever they gave. */
  calls: number;
  /** Entries still due a call when the check ended. */
  due: number;
  ended: AgentMemoryCanonEnd;
}

/** Writes the hold or release a verdict asks for, onto the version that was checked only. */
async function applyVerdict(
  store: KnowledgeStoreStorage,
  stored: StoredAgentMemory,
  heldAgainstCanon: NonNullable<AgentMemoryEntry["heldAgainstCanon"]> | null,
  now: Date,
): Promise<"written" | "superseded" | "refused"> {
  try {
    const recorded = await recordAgentMemory(store, {
      entry: { ...stored.entry, heldAgainstCanon, recordedAt: now.toISOString() },
      // The entry's evidence was checked when it was written; holding it changes no evidence.
      checkEvidence: async () => ({ verdict: "verified" }),
      // A newer version the agent wrote meanwhile is checked on its own, never overwritten.
      expectedContentHash: stored.contentHash,
    });
    return recorded.outcome === "recorded" ? "written" : "superseded";
  } catch (error) {
    if (!(error instanceof AgentMemoryError)) throw error;
    return error.code === "agent_memory_superseded" ? "superseded" : "refused";
  }
}

/** The rules in force as the check sends them, by key, and why they are not all of them. */
async function canonRules(store: KnowledgeStoreStorage, root: string) {
  const read = await readDeliverableKnowledgeRules(store, root);
  const active = read.rules
    .filter((rule) => rule.state === "active")
    .map((rule) => ({ ruleId: rule.ruleId, title: rule.title, text: rule.text }));
  const rules = new Map<string, AgentMemoryCanonRule>(
    agentMemoryCanonRuleParts(active)
      .flat()
      .map((rule) => [agentMemoryCanonRuleKey(rule), rule]),
  );
  const gap =
    read.unreadable.length > 0
      ? ("rules_unreadable" as const)
      : rules.size < active.length
        ? ("rules_over_cap" as const)
        : null;
  return { digest: read.ruleSetDigest, rules, unreadable: read.unreadable, gap };
}

interface CanonCycle {
  context: InstructionCaptureContext;
  store: KnowledgeStoreStorage;
  state: AgentMemoryCanonState;
  digest: string;
  rules: ReadonlyMap<string, AgentMemoryCanonRule>;
  /** No consistent verdict settles while a rule in force is one no call can carry or read. */
  whole: boolean;
  now: Date;
  result: AgentMemoryCanonResult;
}

/**
 * One entry against one part of the rules; `null` when the call gave no verdict to read. A call the
 * cycle's end cut short says nothing about the entry, so it is told apart from one that failed.
 */
async function judgeEntry(
  cycle: CanonCycle,
  { key, stored: { entry } }: AgentMemoryCanonDue,
  rules: readonly AgentMemoryCanonRule[],
): Promise<AgentMemoryCanonVerdict | "deferred" | "cycle_aborted" | null> {
  // The same question keeps its identity, so a deferred call is asked again as itself.
  const identity = JSON.stringify([key, rules.map(agentMemoryCanonRuleKey)]);
  const call = await runGovernedCaptureCall({
    context: cycle.context,
    call: {
      captureId: `kcap_${sha256(identity).slice(7, 31)}`,
      runPrefix: "memcanon",
      turnEventPrefix: "kmem",
      stage: AGENT_MEMORY_CANON_STAGE,
    },
    systemPrompt: agentMemoryCanonInstruction,
    catalogEntries: [],
    sourceRevision: cycle.digest,
    request: async () =>
      agentMemoryCanonRequest({
        entry: { kind: entry.kind, subject: entry.subject, text: entry.text },
        rules,
      }),
  });
  if (call.status === "deferred") return "deferred";
  if (call.status !== "assessed") return cycle.context.signal.aborted ? "cycle_aborted" : null;
  try {
    return parseAgentMemoryCanonResponse(call.value, new Set(rules.map((rule) => rule.ruleId)));
  } catch {
    return null;
  }
}

/** Writes what an entry's checks ask for, and counts it as settled only once that is written. */
async function settle(
  cycle: CanonCycle,
  { stored, key }: AgentMemoryCanonDue,
  ruleIds: string[] | null,
): Promise<void> {
  const { state, result, now } = cycle;
  const held = agentMemoryCanonHeld(stored);
  const hold =
    ruleIds === null
      ? null
      : { ruleIds, ruleSetDigest: cycle.digest, checkedAt: now.toISOString() };
  const applied =
    hold === null && !held ? "written" : await applyVerdict(cycle.store, stored, hold, now);
  if (applied === "refused") {
    // Asked again later: a hold or release that was not written is a check that did not finish.
    delete state.judged[key];
    noteAgentMemoryCanonFailure(state, key, now);
    result.failed += 1;
    return;
  }
  delete state.failed[key];
  // A newer version superseded the one checked; it is checked on its own, not counted here.
  if (applied === "superseded") return;
  result.checked += 1;
  if (hold !== null) result.held += 1;
  else if (held) result.released += 1;
}

/** Takes one verdict in; returns whether the entry still misses a rule this cycle may ask about. */
async function takeVerdict(
  cycle: CanonCycle,
  item: AgentMemoryCanonDue,
  asked: readonly string[],
  verdict: AgentMemoryCanonVerdict | null,
): Promise<boolean> {
  const { state, rules, now } = cycle;
  if (verdict === null) {
    noteAgentMemoryCanonFailure(state, item.key, now);
    cycle.result.failed += 1;
    return false;
  }
  if (verdict.verdict === "contradicts") {
    const named = new Set(verdict.ruleIds);
    const against = asked.filter((key) => named.has(rules.get(key)!.ruleId));
    noteAgentMemoryCanonAgainst(state, item.key, against);
    await settle(cycle, item, verdict.ruleIds);
    return false;
  }
  noteAgentMemoryCanonConsistent(state, item.key, asked);
  delete state.failed[item.key];
  const inForce = new Set(rules.keys());
  const held = agentMemoryCanonHeld(item.stored);
  item.missing = agentMemoryCanonMissing(state, item.key, held, inForce) ?? [];
  if (item.missing.length > 0) return true;
  if (cycle.whole) await settle(cycle, item, null);
  return false;
}

/** Why no further call may start, or null when one may. */
async function endBeforeCall(cycle: CanonCycle, due: number): Promise<AgentMemoryCanonEnd | null> {
  const { context, now, result } = cycle;
  if (due === 0) return "none_due";
  if (context.signal.aborted) return "cycle_aborted";
  if (result.calls >= CALLS_PER_CYCLE) return "calls_spent";
  if (context.now().getTime() - now.getTime() >= CHECK_MILLISECONDS) return "time_spent";
  return (await upgradeWaiting(context)) ? "upgrade_waiting" : null;
}

/**
 * Judges entries due a check, a few calls a cycle, until one of `AgentMemoryCanonEnd`. Each answer
 * is kept before the next call starts, so an error or a killed process loses at most one.
 */
export async function checkAgentMemoryAgainstCanon(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
): Promise<AgentMemoryCanonResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const read = await canonRules(store, root);
  const { digest, rules, gap } = read;
  const state = await readAgentMemoryCanonState(root);
  noteAgentMemoryCanonRules(state, read);
  const result: AgentMemoryCanonResult = {
    checked: 0,
    held: 0,
    released: 0,
    failed: 0,
    calls: 0,
    due: 0,
    ended: "none_due",
  };
  // The check has bounds of its own. The one call the turn gives all owner-turn work would let it
  // ask one part of one entry a cycle, and leave none for the work beside it (ADR-0951).
  const { providerQuantum: _shared, ...own } = context;
  const cycle: CanonCycle = {
    context: own,
    store,
    state,
    digest,
    rules,
    whole: gap === null,
    now,
    result,
  };
  const entries = (await readAgentMemory(store, null)).entries;
  const reached = await readLastReached(root, store, new Set(entries.map((item) => item.itemId)));
  const all = agentMemoryCanonDue(state, entries, new Set(rules.keys()), now, reached);
  // The rule that held it is gone and every other rule agrees: released without a call.
  if (cycle.whole)
    for (const item of all) if (item.missing.length === 0) await settle(cycle, item, null);
  const due = all.filter((item) => item.missing.length > 0);
  const current = new Set(entries.map(agentMemoryCanonKey));
  const keep = () => writeAgentMemoryCanonState(root, state, current);
  await keep();
  let ended = await endBeforeCall(cycle, due.length);
  while (ended === null) {
    const item = due[0]!;
    const missing = new Set(item.missing);
    const [part = []] = agentMemoryCanonRuleParts(
      [...rules].filter(([key]) => missing.has(key)).map(([, rule]) => rule),
    );
    const verdict = await judgeEntry(cycle, item, part);
    if (verdict !== "deferred") result.calls += 1;
    if (verdict === "deferred" || verdict === "cycle_aborted") {
      ended = verdict;
      break;
    }
    if (!(await takeVerdict(cycle, item, part.map(agentMemoryCanonRuleKey), verdict))) due.shift();
    await keep();
    ended = await endBeforeCall(cycle, due.length);
  }
  return { ...result, due: due.length, ended };
}
