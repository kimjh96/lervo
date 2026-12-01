import { resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCanonInstruction,
  agentMemoryCanonRequest,
  agentMemoryCanonRules,
  parseAgentMemoryCanonResponse,
  sha256,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/**
 * ADR-0693 decision 3, "Against canon", in the knowledge resident. Each decision or feedback entry
 * is checked once against the owner rules in force; a rule change checks it again. A
 * contradicted entry gets a new version that holds it back from delivery, naming the rules; one a
 * rule change made consistent is released the same way. A check that could not finish changes
 * nothing and is tried again in a later cycle.
 */
export const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
const CHECKS_PER_CYCLE = 2;
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "canon-checks.json";
const STATE_ENTRIES = 512;

type Checked = Record<string, "consistent" | "contradicts">;

async function readChecked(root: string): Promise<Checked> {
  const value = (await readPrivate(resolve(root, STATE_ROOT, STATE_FILE))) as {
    schemaVersion?: unknown;
    checked?: unknown;
  } | null;
  return value?.schemaVersion === 1 && value.checked !== null && typeof value.checked === "object"
    ? (value.checked as Checked)
    : {};
}

/** The entry's text and the rule set it was checked against; a change to either checks again. */
function checkKey(stored: StoredAgentMemory, ruleSetDigest: string): string {
  const { heldAgainstCanon: _held, recordedAt: _at, ...content } = stored.entry;
  return sha256(`${JSON.stringify(content)}\0${ruleSetDigest}`);
}

export interface AgentMemoryCanonResult {
  checked: number;
  held: number;
  released: number;
  deferred: boolean;
}

/** Checks up to two unchecked entries; stops at a deferral, which the next cycle retries. */
export async function checkAgentMemoryAgainstCanon(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
): Promise<AgentMemoryCanonResult> {
  const root = context.storage.paths.repositoryRoot;
  const result: AgentMemoryCanonResult = { checked: 0, held: 0, released: 0, deferred: false };
  const rules = await readDeliverableKnowledgeRules(store, root);
  const active = rules.rules.filter((rule) => rule.state === "active");
  const carried = agentMemoryCanonRules(
    active.map((rule) => ({ ruleId: rule.ruleId, title: rule.title, text: rule.text })),
  );
  const checked = await readChecked(root);
  const candidates = (await readAgentMemory(store, null)).entries.filter(
    (stored) =>
      (stored.entry.kind === "decision" || stored.entry.kind === "feedback") &&
      checked[checkKey(stored, rules.ruleSetDigest)] === undefined,
  );
  for (const stored of candidates.slice(0, CHECKS_PER_CYCLE)) {
    const key = checkKey(stored, rules.ruleSetDigest);
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: "memcanon",
        turnEventPrefix: "kmem",
        stage: AGENT_MEMORY_CANON_STAGE,
      },
      systemPrompt: agentMemoryCanonInstruction,
      catalogEntries: [],
      sourceRevision: rules.ruleSetDigest,
      request: async () =>
        agentMemoryCanonRequest({
          entry: {
            kind: stored.entry.kind,
            subject: stored.entry.subject,
            text: stored.entry.text,
          },
          rules: carried,
        }),
    });
    if (call.status === "deferred") {
      result.deferred = true;
      break;
    }
    if (call.status !== "assessed") continue;
    let verdict: ReturnType<typeof parseAgentMemoryCanonResponse>;
    try {
      verdict = parseAgentMemoryCanonResponse(
        call.value,
        new Set(carried.map((rule) => rule.ruleId)),
      );
    } catch {
      continue;
    }
    result.checked += 1;
    checked[key] = verdict.verdict;
    const wasHeld = (stored.entry.heldAgainstCanon ?? null) !== null;
    const heldAgainstCanon =
      verdict.verdict === "contradicts"
        ? {
            ruleIds: verdict.ruleIds,
            ruleSetDigest: rules.ruleSetDigest,
            checkedAt: context.now().toISOString(),
          }
        : null;
    if (heldAgainstCanon === null && !wasHeld) continue;
    try {
      const recorded = await recordAgentMemory(store, {
        entry: { ...stored.entry, heldAgainstCanon, recordedAt: context.now().toISOString() },
        // The entry's evidence was checked when it was written; holding it changes no evidence.
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      if (recorded.outcome === "recorded") {
        if (heldAgainstCanon === null) result.released += 1;
        else result.held += 1;
      }
    } catch (error) {
      if (!(error instanceof AgentMemoryError)) throw error;
    }
  }
  const kept = Object.entries(checked).slice(-STATE_ENTRIES);
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    checked: Object.fromEntries(kept),
  });
  return result;
}
