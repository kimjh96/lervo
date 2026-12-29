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
 * The state keeps only the keys of current entries and of rules in force, so it grows with those,
 * never with history; its own reader allows this much.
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
  /** The rules an answer said decide it differently, by key. */
  against?: string[];
  /**
   * `against` came from a question about this entry alone, so it settles the entry while it is held.
   * Absent, `against` is a suspicion to ask about alone (ADR-1062): a call about several entries gave
   * it, or a build that did not keep which kind of call did.
   */
  confirmed?: true;
}

interface AgentMemoryCanonRulesSeen {
  /** What delivery compares with the rule set it delivers. */
  digest: string;
  /** The rules the check could send. */
  keys: string[];
  gap: AgentMemoryCanonGap | null;
  /**
   * The key each rule in force had when it was last read, by rule ID. A rule that cannot be read
   * now keeps its earlier key here, so its judgments outlast the gap while every other rule's
   * old keys go. Absent in a record written before this was kept.
   */
  lastRead?: Record<string, string>;
}

export interface AgentMemoryCanonState {
  /** By `agentMemoryCanonKey`. */
  judged: Record<string, AgentMemoryCanonJudged>;
  failed: Record<string, { attempts: number; retryAt: string }>;
  /** Sets of rule keys, by ID. Entries judged against the same rules share one, so the state stays small. */
  sets: Record<string, string[]>;
  /** The rules in force at the last check. */
  rules: AgentMemoryCanonRulesSeen | null;
  /**
   * The most entries the next call may carry, while calls for several entries go without an answer.
   * It outlasts a pass, which may end before the entry that causes it is reached. Absent otherwise,
   * and in a record written before this was kept.
   */
  mostEntries?: number;
  /** True when a record existed but could not be read; it is never taken for an empty one. */
  unreadable?: true;
}

const empty = (): AgentMemoryCanonState => ({ judged: {}, failed: {}, sets: {}, rules: null });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === "string");
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function validRules(rules: unknown): boolean {
  return (
    rules === null ||
    (isRecord(rules) &&
      typeof rules.digest === "string" &&
      isStrings(rules.keys) &&
      (rules.lastRead === undefined || isStringRecord(rules.lastRead)) &&
      (rules.gap === null || rules.gap === "rules_over_cap" || rules.gap === "rules_unreadable"))
  );
}

function validState(value: Record<string, unknown>): boolean {
  const { judged, failed, sets, rules, mostEntries } = value;
  return (
    (mostEntries === undefined || (Number.isSafeInteger(mostEntries) && Number(mostEntries) > 0)) &&
    isRecord(sets) &&
    Object.values(sets).every(isStrings) &&
    isRecord(judged) &&
    Object.values(judged).every(
      (item) =>
        isRecord(item) &&
        typeof item.with === "string" &&
        sets[item.with] !== undefined &&
        (item.against === undefined || isStrings(item.against)) &&
        (item.confirmed === undefined || item.confirmed === true),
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
  const { judged, failed, sets, rules, mostEntries } = value as unknown as AgentMemoryCanonState;
  return { judged, failed, sets, rules, ...(mostEntries === undefined ? {} : { mostEntries }) };
}

const keyOf = (value: unknown): string =>
  sha256(JSON.stringify(value)).slice("sha256:".length, "sha256:".length + KEY_CHARACTERS);

/**
 * The entry's content; a change to it is checked against every rule again. What only Lervo writes on
 * an entry is left out: a hold, the times, whether the entry rests (ADR-1079), and which of its words
 * are out of date (ADR-1087) change no word of it, so an entry that wakes keeps its verdicts.
 */
export function agentMemoryCanonKey(stored: CanonStored): string {
  const {
    heldAgainstCanon: _held,
    recordedAt: _at,
    writtenAt: _written,
    dormant: _rest,
    outdatedParts: _outdated,
    ...content
  } = stored.entry;
  return keyOf(content);
}

/** One rule as the check sends it; changed words make a rule no entry was judged against. */
export function agentMemoryCanonRuleKey(rule: AgentMemoryCanonRule): string {
  return keyOf([rule.ruleId, rule.title, rule.text]);
}

/** Records the rules a check read: `rules` by key, and the IDs of those it could not read. */
export function noteAgentMemoryCanonRules(
  state: AgentMemoryCanonState,
  read: {
    digest: string;
    rules: ReadonlyMap<string, AgentMemoryCanonRule>;
    unreadable: readonly string[];
    gap: AgentMemoryCanonGap | null;
  },
): void {
  const before = state.rules?.lastRead ?? {};
  const lastRead = Object.fromEntries([
    ...read.unreadable.flatMap((ruleId) => {
      const key = before[ruleId];
      return key === undefined ? [] : [[ruleId, key] as const];
    }),
    ...[...read.rules].map(([key, rule]) => [rule.ruleId, key] as const),
  ]);
  state.rules = { digest: read.digest, keys: [...read.rules.keys()], gap: read.gap, lastRead };
}

/** The rules suspected to decide an entry differently, which nothing settled yet. */
export const agentMemoryCanonSuspected = (
  state: AgentMemoryCanonState,
  key: string,
): readonly string[] => {
  const judged = state.judged[key];
  return judged?.confirmed === true ? [] : (judged?.against ?? []);
};

/** Adds rules to those an entry was judged consistent with, and clears a suspicion of them. */
export function noteAgentMemoryCanonConsistent(
  state: AgentMemoryCanonState,
  key: string,
  ruleKeys: readonly string[],
): void {
  const before = state.sets[state.judged[key]?.with ?? ""] ?? [];
  const keys = [...new Set([...before, ...ruleKeys])].sort();
  const id = keyOf(keys);
  state.sets[id] = keys;
  const suspected = agentMemoryCanonSuspected(state, key).filter(
    (rule) => !ruleKeys.includes(rule),
  );
  state.judged[key] = { with: id, ...(suspected.length === 0 ? {} : { against: suspected }) };
}

/** Records rules an answer about several entries said decide this one differently. */
export function noteAgentMemoryCanonSuspected(
  state: AgentMemoryCanonState,
  key: string,
  ruleKeys: readonly string[],
): void {
  noteAgentMemoryCanonConsistent(state, key, []);
  const judged = state.judged[key]!;
  judged.against = [...new Set([...(judged.against ?? []), ...ruleKeys])];
}

/** Records the rules that decide an entry differently, by an answer about it alone. */
export function noteAgentMemoryCanonAgainst(
  state: AgentMemoryCanonState,
  key: string,
  ruleKeys: readonly string[],
): void {
  noteAgentMemoryCanonConsistent(state, key, []);
  Object.assign(state.judged[key]!, { against: [...ruleKeys], confirmed: true });
}

export const agentMemoryCanonHeld = ({ entry }: Pick<CanonStored, "entry">): boolean =>
  (entry.heldAgainstCanon ?? null) !== null;

/**
 * Whether a rule still in force is confirmed to decide the entry differently and the entry is held
 * for it. The judgment alone settles nothing: a hold can go while the judgment stays, when its rule went and
 * came back or the agent wrote the same text again, and the entry would then pass as checked.
 */
const contradicted = (
  judged: AgentMemoryCanonJudged | undefined,
  held: boolean,
  inForce: ReadonlySet<string>,
): boolean =>
  held && judged?.confirmed === true && judged.against?.some((rule) => inForce.has(rule)) === true;

/**
 * The rules in force an entry still has to be judged against. `null` while it is held for a
 * confirmed rule still in force: that settles it whatever the other rules say.
 */
export function agentMemoryCanonMissing(
  state: AgentMemoryCanonState,
  key: string,
  held: boolean,
  inForce: ReadonlySet<string>,
): string[] | null {
  const judged = state.judged[key];
  if (contradicted(judged, held, inForce)) return null;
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
  const why = (key: string, held: boolean): AgentMemoryCanonUnchecked | null => {
    if (state.unreadable === true) return "state_unreadable";
    // With no rule in force there is nothing to be judged against.
    if (rules !== null && inForce.size === 0) return rules.gap;
    const judged = state.judged[key];
    if (rules !== null && judged !== undefined) {
      if (contradicted(judged, held, inForce)) return null;
      if (covered(judged.with)) return rules.gap;
    }
    return state.failed[key] === undefined ? "not_checked_yet" : "check_failed";
  };
  const unchecked = new Map<string, AgentMemoryCanonUnchecked>();
  for (const stored of entries) {
    const reason = why(agentMemoryCanonKey(stored), agentMemoryCanonHeld(stored));
    if (reason !== null) unchecked.set(stored.itemId, reason);
  }
  return unchecked;
}

/** The fields the state reads of a stored entry. */
interface CanonStored {
  itemId: string;
  entry: AgentMemoryEntry;
}

/** Narrows every set to the rules named; sets that become the same are kept once. */
function withRules(
  judged: Record<string, AgentMemoryCanonJudged>,
  sets: Record<string, string[]>,
  rules: ReadonlySet<string>,
): Pick<AgentMemoryCanonState, "judged" | "sets"> {
  const kept: Record<string, string[]> = {};
  const renamed = new Map<string, string>();
  const narrowed = (id: string): string => {
    const known = renamed.get(id);
    if (known !== undefined) return known;
    const keys = (sets[id] ?? []).filter((rule) => rules.has(rule));
    const next = keyOf(keys);
    kept[next] = keys;
    renamed.set(id, next);
    return next;
  };
  const entries = Object.entries(judged).map(([key, { against, ...item }]) => {
    // A suspicion of words no longer in force can never be asked about.
    const kept = item.confirmed ? against : against?.filter((rule) => rules.has(rule));
    return [
      key,
      { ...item, with: narrowed(item.with), ...(kept?.length ? { against: kept } : {}) },
    ] as const;
  });
  return { judged: Object.fromEntries(entries), sets: kept };
}

/**
 * Writes the state with only the entries in `current`, the keys of today's entries: a key of an
 * old text can never be read again. Rules no longer in force go the same way, and a rule in force
 * that cannot be read keeps the key it was last read with. When the check found no rule, every rule
 * stays: nothing is judged then, so nothing grows, and rules that come back find their judgments.
 */
export async function writeAgentMemoryCanonState(
  root: string,
  state: AgentMemoryCanonState,
  current: ReadonlySet<string>,
): Promise<void> {
  const keep = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => current.has(key)));
  const rules = new Set(Object.values(state.rules?.lastRead ?? {}));
  const { judged, sets } =
    rules.size === 0
      ? { judged: keep(state.judged), sets: state.sets }
      : withRules(keep(state.judged), state.sets, rules);
  await writePrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    {
      schemaVersion: STATE_SCHEMA_VERSION,
      judged,
      failed: keep(state.failed),
      sets,
      rules: state.rules,
      mostEntries: state.mostEntries,
    },
    STATE_BYTES,
  );
}
