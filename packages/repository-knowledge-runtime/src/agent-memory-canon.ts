import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCanonInstruction,
  agentMemoryCanonRequest,
  agentMemoryCanonRuleParts,
  parseAgentMemoryCanonResponse,
  sha256,
  type AgentMemoryCanonRule,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import {
  agentMemoryCanonCheckable,
  agentMemoryCanonKey,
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
 * ADR-0693 decision 3, "Against canon", in the knowledge resident. Each decision or feedback entry
 * is checked once against the owner rules in force; a rule change checks it again. A
 * contradicted entry gets a new version that holds it back from delivery, naming the rules; one a
 * rule change made consistent is released the same way. A check that could not finish is never
 * passed: it is recorded with its reason, retried after a growing wait so it cannot starve the
 * other entries, and the entry is delivered marked unchecked until a check settles it.
 */
export const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
const CHECKS_PER_CYCLE = 2;
const RETRY_FIRST_MS = 10 * 60_000;
const RETRY_LONGEST_MS = 24 * 3_600_000;
export interface AgentMemoryCanonResult {
  checked: number;
  held: number;
  released: number;
  failed: number;
  deferred: boolean;
}

function fail(
  state: AgentMemoryCanonState,
  key: string,
  reason: "check_failed" | "rules_over_cap" | "rules_unreadable",
  now: Date,
): void {
  const attempts = (state.failed[key]?.attempts ?? 0) + 1;
  const wait = Math.min(RETRY_FIRST_MS * 2 ** (attempts - 1), RETRY_LONGEST_MS);
  state.failed[key] = { reason, attempts, retryAt: new Date(now.getTime() + wait).toISOString() };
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

type CanonVerdict = ReturnType<typeof parseAgentMemoryCanonResponse>;

/**
 * ADR-0852 §7: one entry judged against every part of the rules, in order, from the first part not
 * yet answered. It is consistent only when every part says so, and contradicted as soon as one
 * part does. A part whose answer cannot be read ends the check unsettled. A deferred part names
 * itself, so the parts before it are not asked again. The first part keeps the call identity a
 * single-part check always had; each later part has its own.
 */
async function judgeAgainstRuleParts(
  context: InstructionCaptureContext,
  stored: StoredAgentMemory,
  key: string,
  parts: readonly AgentMemoryCanonRule[][],
  from: number,
  sourceRevision: string,
): Promise<CanonVerdict | null | { deferredAt: number }> {
  for (const [index, part] of parts.entries()) {
    if (index < from) continue;
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${(index === 0 ? key : sha256(`${key}:${index}`)).slice(7, 31)}`,
        runPrefix: "memcanon",
        turnEventPrefix: "kmem",
        stage: AGENT_MEMORY_CANON_STAGE,
      },
      systemPrompt: agentMemoryCanonInstruction,
      catalogEntries: [],
      sourceRevision,
      request: async () =>
        agentMemoryCanonRequest({
          entry: {
            kind: stored.entry.kind,
            subject: stored.entry.subject,
            text: stored.entry.text,
          },
          rules: part,
        }),
    });
    if (call.status === "deferred") return { deferredAt: index };
    if (call.status !== "assessed") return null;
    let verdict: CanonVerdict;
    try {
      verdict = parseAgentMemoryCanonResponse(call.value, new Set(part.map((rule) => rule.ruleId)));
    } catch {
      return null;
    }
    if (verdict.verdict === "contradicts") return verdict;
  }
  return { verdict: "consistent" };
}

/** Checks up to two entries due a check; stops at a deferral, which the next cycle retries. */
export async function checkAgentMemoryAgainstCanon(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
): Promise<AgentMemoryCanonResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const result: AgentMemoryCanonResult = {
    checked: 0,
    held: 0,
    released: 0,
    failed: 0,
    deferred: false,
  };
  const rules = await readDeliverableKnowledgeRules(store, root);
  const active = rules.rules.filter((rule) => rule.state === "active");
  const parts = agentMemoryCanonRuleParts(
    active.map((rule) => ({ ruleId: rule.ruleId, title: rule.title, text: rule.text })),
  );
  const carried = parts.flat().length;
  // A rule that cannot be read is a rule the check did not see: like a rule past the cap, it lets
  // no `consistent` verdict settle, and the record of checks is not pruned against a digest it
  // may have changed.
  const unreadable = rules.unreadable.length > 0;
  const partial = carried < active.length || unreadable;
  const state = await readAgentMemoryCanonState(root);
  const all = (await readAgentMemory(store, null)).entries;
  const candidates = all.filter((stored) => {
    if (!agentMemoryCanonCheckable(stored)) return false;
    const key = agentMemoryCanonKey(stored, rules.ruleSetDigest);
    const failed = state.failed[key];
    return (
      state.checked[key] === undefined &&
      (failed === undefined || Date.parse(failed.retryAt) <= now.getTime())
    );
  });
  // With no rule in force, one call still records that the entry was checked.
  const sent = parts.length === 0 ? [[]] : parts;
  const partsDigest = sha256(JSON.stringify(sent.map((part) => part.map((rule) => rule.ruleId))));
  for (const stored of candidates.slice(0, CHECKS_PER_CYCLE)) {
    const key = agentMemoryCanonKey(stored, rules.ruleSetDigest);
    const answered = state.answered[key];
    const from = answered?.partsDigest === partsDigest ? answered.parts : 0;
    const verdict = await judgeAgainstRuleParts(
      context,
      stored,
      key,
      sent,
      Math.min(from, sent.length - 1),
      rules.ruleSetDigest,
    );
    if (verdict !== null && "deferredAt" in verdict) {
      if (verdict.deferredAt > 0) state.answered[key] = { partsDigest, parts: verdict.deferredAt };
      result.deferred = true;
      break;
    }
    delete state.answered[key];
    // A consistent verdict over part of the rules settles nothing; a contradiction still holds.
    if (verdict === null || (partial && verdict.verdict === "consistent")) {
      fail(
        state,
        key,
        verdict === null ? "check_failed" : unreadable ? "rules_unreadable" : "rules_over_cap",
        now,
      );
      result.failed += 1;
      continue;
    }
    const wasHeld = (stored.entry.heldAgainstCanon ?? null) !== null;
    const heldAgainstCanon =
      verdict.verdict === "contradicts"
        ? {
            ruleIds: verdict.ruleIds,
            ruleSetDigest: rules.ruleSetDigest,
            checkedAt: now.toISOString(),
          }
        : null;
    // A verdict counts as settled only once what it asks for is written, or a newer version
    // superseded it; a refused hold is a check that did not finish, never one passed.
    const applied =
      heldAgainstCanon === null && !wasHeld
        ? "written"
        : await applyVerdict(store, stored, heldAgainstCanon, now);
    if (applied === "refused") {
      fail(state, key, "check_failed", now);
      result.failed += 1;
      continue;
    }
    delete state.failed[key];
    // A newer version superseded the one checked; it is checked on its own, not counted here.
    if (applied === "superseded") continue;
    result.checked += 1;
    state.checked[key] = verdict.verdict;
    if (heldAgainstCanon === null && !wasHeld) continue;
    if (heldAgainstCanon === null) result.released += 1;
    else result.held += 1;
  }
  if (unreadable) {
    // Keep every key while a rule is unreadable: the digest that would prune them may be wrong.
    await writeAgentMemoryCanonState(
      root,
      state,
      new Set([
        ...Object.keys(state.checked),
        ...Object.keys(state.failed),
        ...Object.keys(state.answered),
      ]),
    );
    return result;
  }
  await writeAgentMemoryCanonState(
    root,
    state,
    new Set(
      all
        .filter(agentMemoryCanonCheckable)
        .map((stored) => agentMemoryCanonKey(stored, rules.ruleSetDigest)),
    ),
  );
  return result;
}
