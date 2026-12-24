import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  sha256,
  type AgentMemoryCanonRule,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import { writePrivate } from "./instruction-capture-private-file.js";

/**
 * What the check against canon (ADR-0693 decision 3) settled, kept apart from the check itself so
 * delivery can mark unsettled entries without loading the provider path. It keeps, for each entry,
 * the rules it was judged against one by one, so a rule change asks only about the changed rule.
 */
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "canon-checks.json";
const STATE_SCHEMA_VERSION = 3;
/**
 * The state keeps only the keys of current entries, so it grows with the store's entries, never
 * with history; its own reader allows this much.
 */
const STATE_BYTES = 4 * 1024 * 1024;
/** Enough of a digest to name an entry, a rule, or a set of rules within one project's state. */
const KEY_CHARACTERS = 24;

/** Why no check covers every rule in force, whatever an entry was judged against. */
export type AgentMemoryCanonGap =
  /** An owner rule alone exceeds what one call carries; only a contradiction is ever settled. */
  | "rules_over_cap"
  /** An owner rule in force could not be read, so no check saw every rule. */
  | "rules_unreadable";

/** Why an entry is not checked against the rules in force yet. */
export type AgentMemoryCanonUnchecked =
  | AgentMemoryCanonGap
  | "not_checked_yet"
  /** The call failed, or its response did not judge the entry. */
  | "check_failed"
  /** The record of checks could not be read, so no entry counts as checked until it is rewritten. */
  | "state_unreadable";

/** One entry's checks so far. */
interface AgentMemoryCanonJudged {
  /** The rules it was judged consistent with, by the ID of their set in `sets`. */
  with: string;
  /** The rules that decide it differently, by key, once a check said so. */
  against?: string[];
}

export interface AgentMemoryCanonState {
  /** By `agentMemoryCanonKey`. */
  judged: Record<string, AgentMemoryCanonJudged>;
  failed: Record<string, { attempts: number; retryAt: string }>;
  /** Sets of rule keys, by ID. Entries judged against the same rules share one, so the state stays small. */
  sets: Record<string, string[]>;
  /** The rules in force at the last check: the digest delivery compares, and their keys. */
  rules: { digest: string; keys: string[]; gap: AgentMemoryCanonGap | null } | null;
  /** True when a record existed but could not be read; it is never taken for an empty one. */
  unreadable?: true;
}

const empty = (): AgentMemoryCanonState => ({ judged: {}, failed: {}, sets: {}, rules: null });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function validRules(rules: unknown): boolean {
  return (
    rules === null ||
    (isRecord(rules) &&
      typeof rules.digest === "string" &&
      isStrings(rules.keys) &&
      (rules.gap === null || rules.gap === "rules_over_cap" || rules.gap === "rules_unreadable"))
  );
}

function validState({ judged, failed, sets, rules }: Record<string, unknown>): boolean {
  return (
    isRecord(sets) &&
    Object.values(sets).every(isStrings) &&
    isRecord(judged) &&
    Object.values(judged).every(
      (item) =>
        isRecord(item) &&
        typeof item.with === "string" &&
        sets[item.with] !== undefined &&
        (item.against === undefined || isStrings(item.against)),
    ) &&
    isRecord(failed) &&
    Object.values(failed).every(
      (item) =>
        isRecord(item) && Number.isSafeInteger(item.attempts) && typeof item.retryAt === "string",
    ) &&
    validRules(rules)
  );
}

export async function readAgentMemoryCanonState(root: string): Promise<AgentMemoryCanonState> {
  const path = resolve(root, STATE_ROOT, STATE_FILE);
  const unreadable: AgentMemoryCanonState = { ...empty(), unreadable: true };
  let value: unknown;
  try {
    const observed = await lstat(path);
    if (!observed.isFile() || observed.size > STATE_BYTES) return unreadable;
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? empty() : unreadable;
  }
  if (!isRecord(value)) return unreadable;
  // Schemas 1 and 2 kept verdicts by a digest of the whole rule set, which names no rule, so they
  // settle nothing here: every entry is due again.
  if (value.schemaVersion === 1 || value.schemaVersion === 2) return empty();
  if (value.schemaVersion !== STATE_SCHEMA_VERSION || !validState(value)) return unreadable;
  const { judged, failed, sets, rules } = value as unknown as AgentMemoryCanonState;
  return { judged, failed, sets, rules };
}

const keyOf = (value: unknown): string =>
  sha256(JSON.stringify(value)).slice("sha256:".length, "sha256:".length + KEY_CHARACTERS);

/** The entry's content; a change to it is checked against every rule again. */
export function agentMemoryCanonKey(stored: CanonStored): string {
  const { heldAgainstCanon: _held, recordedAt: _at, ...content } = stored.entry;
  return keyOf(content);
}

/** One rule as the check sends it; changed words make a rule no entry was judged against. */
export function agentMemoryCanonRuleKey(rule: AgentMemoryCanonRule): string {
  return keyOf([rule.ruleId, rule.title, rule.text]);
}

/** Adds rules to those an entry was judged consistent with. */
export function noteAgentMemoryCanonConsistent(
  state: AgentMemoryCanonState,
  key: string,
  ruleKeys: readonly string[],
): void {
  const before = state.sets[state.judged[key]?.with ?? ""] ?? [];
  const keys = [...new Set([...before, ...ruleKeys])].sort();
  const id = keyOf(keys);
  state.sets[id] = keys;
  state.judged[key] = { with: id };
}

/** Records the rules that decide an entry differently. */
export function noteAgentMemoryCanonAgainst(
  state: AgentMemoryCanonState,
  key: string,
  ruleKeys: readonly string[],
): void {
  noteAgentMemoryCanonConsistent(state, key, []);
  state.judged[key]!.against = [...ruleKeys];
}

/**
 * The rules in force an entry still has to be judged against. `null` once a rule still in force
 * decides it differently: that settles it whatever the other rules say.
 */
export function agentMemoryCanonMissing(
  state: AgentMemoryCanonState,
  key: string,
  inForce: ReadonlySet<string>,
): string[] | null {
  const judged = state.judged[key];
  if (judged?.against?.some((rule) => inForce.has(rule)) === true) return null;
  const seen = new Set(state.sets[judged?.with ?? ""] ?? []);
  return [...inForce].filter((rule) => !seen.has(rule));
}

/**
 * The entries not yet settled against the rule set `ruleSetDigest`, by item ID, with why; delivery
 * marks them. An entry no check could settle is never shown as if one had. A digest the last check
 * did not see leaves every entry unsettled until the next one reads the rules.
 */
export async function agentMemoryCanonUnchecked(
  root: string,
  entries: readonly CanonStored[],
  ruleSetDigest: string,
): Promise<Map<string, AgentMemoryCanonUnchecked>> {
  const state = await readAgentMemoryCanonState(root);
  const rules = state.rules?.digest === ruleSetDigest ? state.rules : null;
  const inForce = new Set(rules?.keys ?? []);
  // Entries judged against the same rules share a set, so each set is compared once.
  const covers = new Map<string, boolean>();
  const covered = (id: string): boolean => {
    const known = covers.get(id);
    if (known !== undefined) return known;
    const seen = new Set(state.sets[id] ?? []);
    const all = [...inForce].every((rule) => seen.has(rule));
    covers.set(id, all);
    return all;
  };
  const why = (key: string): AgentMemoryCanonUnchecked | null => {
    if (state.unreadable === true) return "state_unreadable";
    // With no rule in force there is nothing to be judged against.
    if (rules !== null && inForce.size === 0) return rules.gap;
    const judged = state.judged[key];
    if (rules !== null && judged !== undefined) {
      if (judged.against?.some((rule) => inForce.has(rule)) === true) return null;
      if (covered(judged.with)) return rules.gap;
    }
    return state.failed[key] === undefined ? "not_checked_yet" : "check_failed";
  };
  const unchecked = new Map<string, AgentMemoryCanonUnchecked>();
  for (const stored of entries) {
    const reason = why(agentMemoryCanonKey(stored));
    if (reason !== null) unchecked.set(stored.itemId, reason);
  }
  return unchecked;
}

/** The fields the state reads of a stored entry. */
interface CanonStored {
  itemId: string;
  entry: AgentMemoryEntry;
}

/**
 * Writes the state with only the entries in `current`, the keys of today's entries: a key of an
 * old text can never be read again. `null` keeps every entry.
 */
export async function writeAgentMemoryCanonState(
  root: string,
  state: AgentMemoryCanonState,
  current: ReadonlySet<string> | null,
): Promise<void> {
  const keep = <T>(record: Record<string, T>, held: ReadonlySet<string> | null) =>
    held === null
      ? record
      : Object.fromEntries(Object.entries(record).filter(([key]) => held.has(key)));
  const judged = keep(state.judged, current);
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: STATE_SCHEMA_VERSION,
    judged,
    failed: keep(state.failed, current),
    sets: keep(state.sets, new Set(Object.values(judged).map((item) => item.with))),
    rules: state.rules,
  });
}
