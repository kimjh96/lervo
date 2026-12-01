import { resolve } from "node:path";

import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * What the check against canon (ADR-0693 decision 3) settled, kept apart from the check itself so
 * delivery can mark unsettled entries without loading the provider path.
 */
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "canon-checks.json";
const STATE_ENTRIES = 512;

/** Why an entry is not checked against the rules in force yet. */
export type AgentMemoryCanonUnchecked =
  | "not_checked_yet"
  /** The call failed, or its response could not be read. */
  | "check_failed"
  /** The rules in force exceed what one call carries; only a contradiction is ever settled. */
  | "rules_over_cap";

export interface AgentMemoryCanonState {
  checked: Record<string, "consistent" | "contradicts">;
  failed: Record<
    string,
    {
      reason: Exclude<AgentMemoryCanonUnchecked, "not_checked_yet">;
      attempts: number;
      retryAt: string;
    }
  >;
}

export async function readAgentMemoryCanonState(root: string): Promise<AgentMemoryCanonState> {
  const value = (await readPrivate(resolve(root, STATE_ROOT, STATE_FILE))) as {
    schemaVersion?: unknown;
    checked?: unknown;
    failed?: unknown;
  } | null;
  const record = (field: unknown) =>
    field !== null && typeof field === "object" ? (field as Record<string, never>) : {};
  if (value?.schemaVersion === 1) return { checked: record(value.checked), failed: {} };
  if (value?.schemaVersion === 2)
    return { checked: record(value.checked), failed: record(value.failed) };
  return { checked: {}, failed: {} };
}

/** The entry's text and the rule set it was checked against; a change to either checks again. */
export function agentMemoryCanonKey(stored: CanonStored, ruleSetDigest: string): string {
  const { heldAgainstCanon: _held, recordedAt: _at, ...content } = stored.entry;
  return sha256(`${JSON.stringify(content)}\0${ruleSetDigest}`);
}

export function agentMemoryCanonCheckable(stored: CanonStored): boolean {
  return stored.entry.kind === "decision" || stored.entry.kind === "feedback";
}

/**
 * The entries not yet settled against the rule set `ruleSetDigest`, by item ID, with why; delivery
 * marks them. An entry no check could settle is never shown as if one had.
 */
export async function agentMemoryCanonUnchecked(
  root: string,
  entries: readonly CanonStored[],
  ruleSetDigest: string,
): Promise<Map<string, AgentMemoryCanonUnchecked>> {
  const state = await readAgentMemoryCanonState(root);
  const unchecked = new Map<string, AgentMemoryCanonUnchecked>();
  for (const stored of entries) {
    if (!agentMemoryCanonCheckable(stored)) continue;
    const key = agentMemoryCanonKey(stored, ruleSetDigest);
    if (state.checked[key] !== undefined) continue;
    unchecked.set(stored.itemId, state.failed[key]?.reason ?? "not_checked_yet");
  }
  return unchecked;
}

/** The fields the state reads of a stored entry. */
interface CanonStored {
  itemId: string;
  entry: AgentMemoryEntry;
}

export async function writeAgentMemoryCanonState(
  root: string,
  state: AgentMemoryCanonState,
): Promise<void> {
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: 2,
    checked: Object.fromEntries(Object.entries(state.checked).slice(-STATE_ENTRIES)),
    failed: Object.fromEntries(Object.entries(state.failed).slice(-STATE_ENTRIES)),
  });
}
