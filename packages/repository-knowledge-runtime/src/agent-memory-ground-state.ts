import type { recordEffectNotice } from "@lervo/project";
import type { AgentMemoryGroundJudgment } from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_BYTES, AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import type { AgentMemoryRetry } from "./agent-memory-retry.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * What ADR-1071 keeps about the ground of each delivered entry: the ground it was last judged on, or
 * first seen with, and whether that moved since. It holds digests, never a line of a file.
 */
const STATE_FILE = "ground.json";
const STATE_SCHEMA_VERSION = 1;

/** The ground of one entry at one moment, as digests. */
export interface MemoryGround {
  /** Which of the work records it names had ended. */
  work: string;
  /** The lines of its files around the names it uses; null when no line carries one. */
  lines: string | null;
}

export interface TrackedMemory {
  /** The words and paths that were judged; an entry written anew starts again. */
  words: string;
  ground: MemoryGround;
  /** What moved since the entry was last settled; ended work goes before lines. */
  moved: "work" | "lines" | null;
  /** What one judgment on this ground put in doubt; a second one decides (ADR-1087). */
  doubted?: AgentMemoryGroundJudgment;
  judgedAt?: string;
  failed?: AgentMemoryRetry;
}

export type EffectNotice = Parameters<typeof recordEffectNotice>[1];

export interface MemoryGroundState {
  /** The commit `items` were last compared with; null before the first look. */
  tip: string | null;
  /** By item ID. */
  items: Record<string, TrackedMemory>;
  /**
   * The words of each entry this judgment put to rest, by item ID. An agent that records the same
   * words again overrules the judgment, so they are not judged again until their ground moves.
   */
  rested: Record<string, string>;
  /** Notices not yet written; each is tried again by the next pass. */
  pendingNotices: EffectNotice[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function isVerdict(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { verdict, words, shown } = value;
  if (verdict === "keep" || verdict === "unsure" || verdict === "unproven") return true;
  return (
    (verdict === "partly"
      ? typeof words === "string"
      : verdict === "changed" || verdict === "over") &&
    isRecord(shown) &&
    typeof shown.in === "string" &&
    typeof shown.quote === "string"
  );
}

function isDoubt(value: unknown): boolean {
  return (
    isRecord(value) &&
    isVerdict(value.verdict) &&
    Array.isArray(value.soNow) &&
    value.soNow.every((words) => typeof words === "string")
  );
}

function isTracked(value: unknown): value is TrackedMemory {
  if (!isRecord(value) || !isRecord(value.ground)) return false;
  const { ground, failed } = value;
  return (
    typeof value.words === "string" &&
    (value.moved === null || value.moved === "work" || value.moved === "lines") &&
    typeof ground.work === "string" &&
    (ground.lines === null || typeof ground.lines === "string") &&
    (value.doubted === undefined || isDoubt(value.doubted)) &&
    (value.judgedAt === undefined || typeof value.judgedAt === "string") &&
    (failed === undefined ||
      (isRecord(failed) &&
        Number.isSafeInteger(failed.attempts) &&
        typeof failed.retryAt === "string"))
  );
}

/**
 * The kept state. An item that does not read is seen as new, which asks about it once more and
 * loses nothing.
 */
export async function readMemoryGroundState(root: string): Promise<MemoryGroundState> {
  const value = await readPrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    AGENT_MEMORY_STATE_BYTES,
  );
  if (!isRecord(value) || value.schemaVersion !== STATE_SCHEMA_VERSION)
    return { tip: null, items: {}, rested: {}, pendingNotices: [] };
  const items = isRecord(value.items) ? Object.entries(value.items) : [];
  const rested = isRecord(value.rested) ? Object.entries(value.rested) : [];
  return {
    tip: typeof value.tip === "string" ? value.tip : null,
    items: Object.fromEntries(
      items.filter((item): item is [string, TrackedMemory] => isTracked(item[1])),
    ),
    rested: Object.fromEntries(
      rested.filter((item): item is [string, string] => typeof item[1] === "string"),
    ),
    pendingNotices: Array.isArray(value.pendingNotices)
      ? (value.pendingNotices as EffectNotice[])
      : [],
  };
}

export async function writeMemoryGroundState(
  root: string,
  state: MemoryGroundState,
): Promise<void> {
  await writePrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    { schemaVersion: STATE_SCHEMA_VERSION, ...state },
    AGENT_MEMORY_STATE_BYTES,
  );
}
