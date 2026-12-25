// ADR-0728: the newest measure of the session block a hosted launch appended, and whether the
// newest launch's provider CLI could take one, kept in one private file per repository. The block
// is never cut for its size; the attention report only gives notice above the threshold, and each
// item clears when a later launch measures at or under it. Keys this module does not own, such as
// the every-reply endings' measure, are kept as they are.
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import type { SessionBlock } from "./hosted-session-block.js";

export const SESSION_BLOCK_SIZE = ".lervo/state/knowledge/session-block-size.json";
/** Above this many characters, a launch's block gets a `session_block_large` notice. */
export const SESSION_BLOCK_NOTICE_CHARACTERS = 4000;
const MAXIMUM_BYTES = 64 * 1024;
const LARGEST_RULES = 3;

export interface SessionBlockMeasure {
  readonly at: string;
  readonly characters: number;
  readonly threshold: number;
  readonly rules: number;
  readonly instructions: number;
  readonly largestRules: readonly { readonly ruleId: string; readonly characters: number }[];
  readonly unplacedRules: number;
}

export interface SessionBlockUnsupported {
  readonly at: string;
  readonly provider: string;
  readonly version: string | null;
}

/** A launch that could not tell whether the provider CLI takes the block, and why. */
export interface SessionBlockUnchecked extends SessionBlockUnsupported {
  /** A closed code, such as `help_timed_out`, `help_failed`, or `help_unrecognized`. */
  readonly reason: string;
}

export interface SessionBlockRecord {
  readonly sessionBlock: SessionBlockMeasure | null;
  readonly unsupported: SessionBlockUnsupported | null;
  readonly unchecked: SessionBlockUnchecked | null;
}

/** The measure of a launch's block. Until derivation places rules, every carried rule is unplaced. */
export function sessionBlockMeasure(block: SessionBlock, at: Date): SessionBlockMeasure {
  return {
    at: at.toISOString(),
    // The room guide is Lervo's own fixed text, which no owner rule or instruction can shorten.
    characters: block.text.length - block.guideCharacters,
    threshold: SESSION_BLOCK_NOTICE_CHARACTERS,
    rules: block.rules.length,
    instructions: block.instructions,
    largestRules: [...block.ruleCharacters]
      .sort((left, right) => right.characters - left.characters)
      .slice(0, LARGEST_RULES),
    unplacedRules: block.rules.length,
  };
}

async function readRaw(root: string): Promise<Record<string, unknown>> {
  const raw = await rawReading(root);
  return raw === "unreadable" ? {} : raw;
}

async function rawReading(root: string): Promise<Record<string, unknown> | "unreadable"> {
  const file = await readPrivateJsonFile(resolve(root, SESSION_BLOCK_SIZE), MAXIMUM_BYTES).catch(
    () => null,
  );
  if (file?.status === "absent") return {};
  const value = file?.status === "read" ? file.value : null;
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : "unreadable";
}

const counts = (value: Record<string, unknown>, names: readonly string[]) =>
  names.every((name) => Number.isSafeInteger(value[name]) && (value[name] as number) >= 0);

function measureOf(value: unknown): SessionBlockMeasure | null {
  const entry = value as Record<string, unknown> | null;
  if (
    entry === null ||
    typeof entry !== "object" ||
    typeof entry.at !== "string" ||
    Number.isNaN(Date.parse(entry.at)) ||
    !counts(entry, ["characters", "threshold", "rules", "instructions", "unplacedRules"]) ||
    !Array.isArray(entry.largestRules)
  )
    return null;
  const largestRules = entry.largestRules.flatMap((rule: Record<string, unknown> | null) =>
    typeof rule?.ruleId === "string" && Number.isSafeInteger(rule.characters)
      ? [{ ruleId: rule.ruleId, characters: rule.characters as number }]
      : [],
  );
  return {
    at: entry.at,
    characters: entry.characters as number,
    threshold: entry.threshold as number,
    rules: entry.rules as number,
    instructions: entry.instructions as number,
    largestRules,
    unplacedRules: entry.unplacedRules as number,
  };
}

function unsupportedOf(value: unknown): SessionBlockUnsupported | null {
  const entry = value as Record<string, unknown> | null;
  return entry !== null &&
    typeof entry === "object" &&
    typeof entry.at === "string" &&
    !Number.isNaN(Date.parse(entry.at)) &&
    typeof entry.provider === "string" &&
    (entry.version === null || typeof entry.version === "string")
    ? { at: entry.at, provider: entry.provider, version: entry.version as string | null }
    : null;
}

function uncheckedOf(value: unknown): SessionBlockUnchecked | null {
  const found = unsupportedOf(value);
  const reason = (value as { reason?: unknown } | null)?.reason;
  return found === null || typeof reason !== "string" || !/^[a-z_]{1,40}$/u.test(reason)
    ? null
    : { ...found, reason };
}

/** The repository's newest measures; nothing when the file is absent or does not read. */
export async function readSessionBlockRecord(root: string): Promise<SessionBlockRecord> {
  return recordOf(await readRaw(root));
}

/** The same measures, telling a file that is there and does not read from one that is not there. */
export async function sessionBlockReading(
  root: string,
): Promise<SessionBlockRecord | "unreadable"> {
  const raw = await rawReading(root);
  return raw === "unreadable" ? raw : recordOf(raw);
}

function recordOf(raw: Record<string, unknown>): SessionBlockRecord {
  return {
    sessionBlock: measureOf(raw.sessionBlock),
    unsupported: unsupportedOf(raw.unsupported),
    unchecked: uncheckedOf(raw.unchecked),
  };
}

/** One launch's outcome for the record. */
export type SessionBlockLaunchOutcome =
  | { readonly kind: "carried"; readonly measure: SessionBlockMeasure }
  | { readonly kind: "unsupported"; readonly unsupported: SessionBlockUnsupported }
  | { readonly kind: "unchecked"; readonly unchecked: SessionBlockUnchecked };

/** The keys an outcome sets: each launch's outcome replaces what earlier launches could not carry. */
function keysOf(outcome: SessionBlockLaunchOutcome): Record<string, unknown> {
  if (outcome.kind === "carried")
    return { sessionBlock: outcome.measure, unsupported: null, unchecked: null };
  if (outcome.kind === "unsupported") return { unsupported: outcome.unsupported, unchecked: null };
  return { unchecked: outcome.unchecked, unsupported: null };
}

/**
 * Keeps a launch's outcome: the measure of the block it carried, which also clears what earlier
 * launches could not carry; the provider and version too old to take one; or a probe that could
 * not tell, and why. The file is replaced whole without a lock; of two launches in the same
 * instant, one outcome is kept.
 */
export async function recordSessionBlockLaunch(
  root: string,
  outcome: SessionBlockLaunchOutcome,
): Promise<void> {
  const raw = await readRaw(root);
  await writePrivateJsonFile(resolve(root, SESSION_BLOCK_SIZE), {
    ...raw,
    schemaVersion: 1,
    ...keysOf(outcome),
  });
}
