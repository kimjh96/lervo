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
  nextAgentMemoryCanonBatch,
  noteAgentMemoryCanonFailure,
  type AgentMemoryCanonDue,
} from "./agent-memory-canon-batch.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import {
  agentMemoryCanonKey,
  agentMemoryCanonMissing,
  agentMemoryCanonRuleKey,
  noteAgentMemoryCanonAgainst,
  noteAgentMemoryCanonConsistent,
  readAgentMemoryCanonState,
  writeAgentMemoryCanonState,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/**
 * ADR-0693 decision 3, "Against canon", in the knowledge resident. Every entry, whatever its kind,
 * is judged once against each owner rule in force, several entries to a call; a rule change asks
 * only about the changed rule. A contradicted entry gets a new version that holds it back from
 * delivery, naming the rules; one a rule change made consistent is released the same way. A check
 * that could not finish is never passed: it is recorded, retried after a growing wait so it cannot
 * starve the other entries, and the entry is delivered marked unchecked until a check settles it.
 */
export const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
const CALLS_PER_CYCLE = 4;
export interface AgentMemoryCanonResult {
  /** Entries this cycle settled against every rule in force. */
  checked: number;
  held: number;
  released: number;
  failed: number;
  deferred: boolean;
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
  return { digest: read.ruleSetDigest, rules, gap };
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

/** One verdict for each entry of the batch, `null` for one the call did not judge. */
async function judgeBatch(
  cycle: CanonCycle,
  batch: { entries: readonly AgentMemoryCanonDue[]; rules: readonly AgentMemoryCanonRule[] },
): Promise<(AgentMemoryCanonVerdict | null)[] | "deferred"> {
  // The same question keeps its identity, so a deferred call is asked again as itself.
  const identity = JSON.stringify([
    batch.entries.map((item) => item.key),
    batch.rules.map(agentMemoryCanonRuleKey),
  ]);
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
        entries: batch.entries.map(({ stored: { entry } }) => ({
          kind: entry.kind,
          subject: entry.subject,
          text: entry.text,
        })),
        rules: batch.rules,
      }),
  });
  if (call.status === "deferred") return "deferred";
  const unjudged = batch.entries.map(() => null);
  if (call.status !== "assessed") return unjudged;
  try {
    return parseAgentMemoryCanonResponse(
      call.value,
      batch.entries.length,
      new Set(batch.rules.map((rule) => rule.ruleId)),
    );
  } catch {
    return unjudged;
  }
}

/** Writes what an entry's checks ask for, and counts it as settled only once that is written. */
async function settle(
  cycle: CanonCycle,
  { stored, key }: AgentMemoryCanonDue,
  ruleIds: string[] | null,
): Promise<void> {
  const { state, result, now } = cycle;
  const held = (stored.entry.heldAgainstCanon ?? null) !== null;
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
  item.missing = agentMemoryCanonMissing(state, item.key, new Set(rules.keys())) ?? [];
  if (item.missing.length > 0) return true;
  if (cycle.whole) await settle(cycle, item, null);
  return false;
}

/** Judges entries due a check, a few calls a cycle; a deferral ends it until the next cycle. */
export async function checkAgentMemoryAgainstCanon(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
): Promise<AgentMemoryCanonResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const { digest, rules, gap } = await canonRules(store, root);
  const state = await readAgentMemoryCanonState(root);
  state.rules = { digest, keys: [...rules.keys()], gap };
  const result = { checked: 0, held: 0, released: 0, failed: 0, deferred: false };
  const cycle: CanonCycle = {
    context,
    store,
    state,
    digest,
    rules,
    whole: gap === null,
    now,
    result,
  };
  const entries = (await readAgentMemory(store, null)).entries;
  const all = agentMemoryCanonDue(state, entries, new Set(rules.keys()), now);
  // The rule that held it is gone and every other rule agrees: released without a call.
  if (cycle.whole)
    for (const item of all) if (item.missing.length === 0) await settle(cycle, item, null);
  let due = all.filter((item) => item.missing.length > 0);
  for (let calls = 0; calls < CALLS_PER_CYCLE && due.length > 0; calls += 1) {
    const batch = nextAgentMemoryCanonBatch(state, due, rules);
    const verdicts = await judgeBatch(cycle, batch);
    if (verdicts === "deferred") {
      result.deferred = true;
      break;
    }
    const asked = batch.rules.map(agentMemoryCanonRuleKey);
    const done = new Set<AgentMemoryCanonDue>();
    for (const [index, item] of batch.entries.entries())
      if (!(await takeVerdict(cycle, item, asked, verdicts[index] ?? null))) done.add(item);
    due = due.filter((item) => !done.has(item));
  }
  // While a rule cannot be read, nothing is pruned: what was judged stays known.
  await writeAgentMemoryCanonState(
    root,
    state,
    gap === "rules_unreadable" ? null : new Set(entries.map(agentMemoryCanonKey)),
  );
  return result;
}
