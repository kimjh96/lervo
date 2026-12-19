import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { writePrivate } from "./instruction-capture-private-file.js";

/**
 * What the check against canon (ADR-0693 decision 3) settled, kept apart from the check itself so
 * delivery can mark unsettled entries without loading the provider path.
 */
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "canon-checks.json";
/**
 * The state keeps only the keys of current entries under the current rule set, so it grows with
 * the store's decisions and corrections, never with history; its own reader allows this much.
 */
const STATE_BYTES = 4 * 1024 * 1024;

/** Why an entry is not checked against the rules in force yet. */
export type AgentMemoryCanonUnchecked =
  | "not_checked_yet"
  /** The call failed, or its response could not be read. */
  | "check_failed"
  /** The rules in force exceed what one call carries; only a contradiction is ever settled. */
  | "rules_over_cap"
  /** An owner rule in force could not be read, so the check did not see every rule. */
  | "rules_unreadable"
  /** The record of checks could not be read, so no entry counts as checked until it is rewritten. */
  | "state_unreadable";

export interface AgentMemoryCanonState {
  checked: Record<string, "consistent" | "contradicts">;
  failed: Record<
    string,
    {
      reason: "check_failed" | "rules_over_cap" | "rules_unreadable";
      attempts: number;
      retryAt: string;
    }
  >;
  /**
   * ADR-0852 §7: for a check sent in parts, how many leading parts answered `consistent`, and the
   * digest of the split they answered, so a deferred later part resumes where it stopped instead
   * of asking the answered parts again. A different split starts over.
   */
  answered: Record<string, { partsDigest: string; parts: number }>;
  /** True when a record existed but could not be read; it is never taken for an empty one. */
  unreadable?: true;
}

function validAnswered(value: unknown): value is AgentMemoryCanonState["answered"] {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).every(
      (item: { partsDigest?: unknown; parts?: unknown } | null) =>
        typeof item?.partsDigest === "string" &&
        Number.isSafeInteger(item.parts) &&
        (item.parts as number) > 0,
    )
  );
}

export async function readAgentMemoryCanonState(root: string): Promise<AgentMemoryCanonState> {
  const path = resolve(root, STATE_ROOT, STATE_FILE);
  const unreadable: AgentMemoryCanonState = {
    checked: {},
    failed: {},
    answered: {},
    unreadable: true,
  };
  let value: {
    schemaVersion?: unknown;
    checked?: unknown;
    failed?: unknown;
    answered?: unknown;
  } | null;
  try {
    const observed = await lstat(path);
    if (!observed.isFile() || observed.size > STATE_BYTES) return unreadable;
    value = JSON.parse(await readFile(path, "utf8")) as typeof value;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { checked: {}, failed: {}, answered: {} }
      : unreadable;
  }
  const record = (field: unknown) =>
    field !== null && typeof field === "object" ? (field as Record<string, never>) : null;
  const checked = record(value?.checked);
  const failed = value?.schemaVersion === 1 ? {} : record(value?.failed);
  // Additive in schema 2: a record written before parts resumed has none.
  const answered = value?.answered === undefined ? {} : value.answered;
  if (
    (value?.schemaVersion !== 1 && value?.schemaVersion !== 2) ||
    checked === null ||
    failed === null ||
    !validAnswered(answered)
  )
    return unreadable;
  return { checked, failed, answered };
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
    unchecked.set(
      stored.itemId,
      state.unreadable === true
        ? "state_unreadable"
        : (state.failed[key]?.reason ?? "not_checked_yet"),
    );
  }
  return unchecked;
}

/** The fields the state reads of a stored entry. */
interface CanonStored {
  itemId: string;
  entry: AgentMemoryEntry;
}

/**
 * Writes the state with only the keys in `current`, the keys of today's entries under today's
 * rule set: a key of an old text or an old rule set can never be read again.
 */
export async function writeAgentMemoryCanonState(
  root: string,
  state: AgentMemoryCanonState,
  current: ReadonlySet<string>,
): Promise<void> {
  const keep = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => current.has(key)));
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: 2,
    checked: keep(state.checked),
    failed: keep(state.failed),
    answered: keep(state.answered),
  });
}
