// ADR-0719: each time a hook found the built set of the rules that apply to every action missing,
// stale, unreadable, or unchecked, and so built it in process or delivered it unchecked, it keeps a
// private record in the repository's Lervo state. The attention report shows the last day of them
// as `repository_rule_set_missed`, so a miss is never a silent pass (owner rule
// `rule_71ba2fb394f82b0827829cd2`).
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

/** One private record per repository, beside the other knowledge hook records. */
export const REPOSITORY_RULE_SET_MISSES = ".lervo/state/knowledge/repository-rule-set-misses.json";
/** How long a miss stays in the record and in the attention report. */
export const REPOSITORY_RULE_SET_MISS_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAXIMUM_MISSES = 32;
const MAXIMUM_BYTES = 16 * 1024;

/**
 * Why a hook did not deliver the built set as it found it:
 * - `missing`, `invalid`, `stale`: it rebuilt the set from the store and delivered all of it;
 * - `unchecked`: the store did not open, so it delivered the set it found without knowing whether
 *   the store changed since;
 * - `unbuildable`: there was no usable set and the store did not build one, so it delivered none
 *   and said so in the session.
 */
export type RepositoryRuleSetMissReason =
  "missing" | "invalid" | "stale" | "unchecked" | "unbuildable";

const REASONS: readonly RepositoryRuleSetMissReason[] = [
  "missing",
  "invalid",
  "stale",
  "unchecked",
  "unbuildable",
];

export interface RepositoryRuleSetMiss {
  readonly at: string;
  readonly reason: RepositoryRuleSetMissReason;
  /** The hook that found it, such as `SessionStart` or `PreToolUse`. */
  readonly hook: string;
}

function missOf(value: unknown): RepositoryRuleSetMiss | null {
  const entry = value as Record<string, unknown> | null;
  return typeof entry?.at === "string" &&
    !Number.isNaN(Date.parse(entry.at)) &&
    REASONS.includes(entry.reason as RepositoryRuleSetMissReason) &&
    typeof entry.hook === "string"
    ? { at: entry.at, reason: entry.reason as RepositoryRuleSetMissReason, hook: entry.hook }
    : null;
}

/** The misses of the last day in the repository at `root`, oldest first; none when unreadable. */
export async function readRepositoryRuleSetMisses(
  root: string,
  now: Date,
): Promise<RepositoryRuleSetMiss[]> {
  const file = await readPrivateJsonFile(resolve(root, REPOSITORY_RULE_SET_MISSES), MAXIMUM_BYTES);
  if (file.status !== "read") return [];
  const misses = (file.value as { misses?: unknown } | null)?.misses;
  if (!Array.isArray(misses)) return [];
  return misses
    .map(missOf)
    .filter((entry): entry is RepositoryRuleSetMiss => entry !== null)
    .filter(
      (entry) => now.getTime() - Date.parse(entry.at) <= REPOSITORY_RULE_SET_MISS_RETENTION_MS,
    );
}

/**
 * Adds one miss, keeping the newest of the last day. The file is replaced whole without a lock,
 * so of two misses in the same instant one may be lost; both deliveries happened all the same.
 */
export async function recordRepositoryRuleSetMiss(
  root: string,
  entry: RepositoryRuleSetMiss,
): Promise<void> {
  const earlier = await readRepositoryRuleSetMisses(root, new Date(entry.at));
  await writePrivateJsonFile(resolve(root, REPOSITORY_RULE_SET_MISSES), {
    schemaVersion: 1,
    misses: [...earlier, entry].slice(-MAXIMUM_MISSES),
  });
}
