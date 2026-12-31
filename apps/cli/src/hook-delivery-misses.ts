// What provider hooks could not finish telling, kept after the answer is out in one private file per
// repository (rule_71ba2fb3). The attention report shows the last day as `hook_delivery_unfinished`;
// the file keeps a week, so the misses of an installed version can be counted. It holds no text,
// path, or session.
import { resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";
import { inOneOrder } from "@lervo/name-order-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import {
  HOOK_DELIVERIES,
  UNFINISHED_CAUSES,
  unfinishedDelivery,
  type HookDeliveryName,
  type UnfinishedCause,
  type UnfinishedDelivery,
} from "./hook-delivery.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { TerminalHookLimits } from "./terminal-hook-limits.js";

export const HOOK_DELIVERY_MISSES = ".lervo/state/knowledge/hook-delivery-misses.json";
/** How long a miss stays in the file. */
export const HOOK_DELIVERY_MISS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** The entries the file keeps; past it, `countedFrom` moves past what was dropped. */
export const MAXIMUM_HOOK_DELIVERY_MISSES = 512;
/** Written for a later version that has to tell its own file apart; this one reads every version. */
const MISSES_FILE_VERSION = 1;
const MAXIMUM_BYTES = 256 * 1024;
const MAXIMUM_KIND_CHARACTERS = 120;

/** How often one delivery did not finish for one cause within one hour (UTC). */
export interface HookDeliveryMiss {
  readonly firstAt: string;
  /** The last of them. */
  readonly at: string;
  readonly delivery: HookDeliveryName;
  readonly cause: UnfinishedCause;
  /** As in `UnfinishedDelivery`. */
  readonly kind: string | null;
  readonly count: number;
}

export interface HookDeliveryMisses {
  /** Every miss since then is counted in `misses`; of earlier ones some may be missing. */
  readonly countedFrom: string;
  /** Oldest first, by the last of each. */
  readonly misses: readonly HookDeliveryMiss[];
}

/** The file holds something no writer of it left, so how many misses there were is unknown. */
export class HookDeliveryMissesUnreadableError extends Error {
  constructor() {
    super(`${HOOK_DELIVERY_MISSES} exists but cannot be read.`);
    this.name = "HookDeliveryMissesUnreadableError";
  }
}

const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

function isMiss(value: unknown): value is HookDeliveryMiss {
  const entry = value as Record<string, unknown> | null;
  return (
    typeof entry === "object" &&
    entry !== null &&
    isTime(entry.firstAt) &&
    isTime(entry.at) &&
    Number.isSafeInteger(entry.count) &&
    (entry.count as number) > 0 &&
    HOOK_DELIVERIES.includes(entry.delivery as HookDeliveryName) &&
    UNFINISHED_CAUSES.includes(entry.cause as UnfinishedCause) &&
    (entry.kind === null || typeof entry.kind === "string")
  );
}

/** The misses kept for the repository at `root`, or null when no hook ever missed there. */
export async function readHookDeliveryMisses(root: string): Promise<HookDeliveryMisses | null> {
  const file = await readPrivateJsonFile(resolve(root, HOOK_DELIVERY_MISSES), MAXIMUM_BYTES);
  if (file.status === "absent") return null;
  const value = (file.status === "read" ? file.value : null) as Record<string, unknown> | null;
  if (!isTime(value?.countedFrom) || !Array.isArray(value.misses) || !value.misses.every(isMiss))
    throw new HookDeliveryMissesUnreadableError();
  return { countedFrom: value.countedFrom, misses: value.misses };
}

const HOUR_CHARACTERS = "2026-12-30T00".length;

/** What one entry counts: the same delivery, cause, and failure within one hour. */
const sameCount = ({ at, delivery, cause, kind }: HookDeliveryMiss): string =>
  JSON.stringify([at.slice(0, HOUR_CHARACTERS), delivery, cause, kind]);

/** `kept` with each of `missed` counted at `at`, oldest first. */
function counted(
  kept: readonly HookDeliveryMiss[],
  missed: readonly UnfinishedDelivery[],
  at: string,
): HookDeliveryMiss[] {
  const entries = new Map(kept.map((entry) => [sameCount(entry), entry]));
  for (const { delivery, cause, kind } of missed) {
    const named = kind === null ? null : kind.slice(0, MAXIMUM_KIND_CHARACTERS);
    const one = { firstAt: at, at, delivery, cause, kind: named, count: 1 };
    const before = entries.get(sameCount(one));
    entries.set(
      sameCount(one),
      before === undefined ? one : { ...before, at, count: before.count + 1 },
    );
  }
  return [...entries.values()].sort((left, right) => inOneOrder(left.at, right.at));
}

/**
 * The entries past the file's bound: the oldest, and those a later call told before those no call
 * tells any more, so that a cause that repeats does not push out what stays untold.
 */
function pastBound(entries: readonly HookDeliveryMiss[]): ReadonlySet<HookDeliveryMiss> {
  const untold = (entry: HookDeliveryMiss) => entry.cause === "not_taken_back";
  const first = [...entries.filter((entry) => !untold(entry)), ...entries.filter(untold)];
  return new Set(first.slice(0, Math.max(0, entries.length - MAXIMUM_HOOK_DELIVERY_MISSES)));
}

/**
 * From when `misses` hold everything, for a reader of those since `from`: an entry counts its hour
 * whole, so one that reaches over `from` moves the start to its first miss.
 */
export function countedSince(from: number, { countedFrom, misses }: HookDeliveryMisses): string {
  const oldest = misses.reduce((time, { firstAt }) => Math.min(time, Date.parse(firstAt)), from);
  return new Date(Math.max(Date.parse(countedFrom), oldest)).toISOString();
}

/** `kept` with `missed` at `at`, within the file's bounds. */
function withMisses(
  kept: HookDeliveryMisses | null,
  missed: readonly UnfinishedDelivery[],
  at: Date,
): HookDeliveryMisses {
  const from = at.getTime() - HOOK_DELIVERY_MISS_RETENTION_MS;
  const recent = counted(kept?.misses ?? [], missed, at.toISOString()).filter(
    (entry) => Date.parse(entry.at) >= from,
  );
  const dropped = pastBound(recent);
  const misses = recent.filter((entry) => !dropped.has(entry));
  const since = countedSince(from, { countedFrom: kept?.countedFrom ?? at.toISOString(), misses });
  // Whatever was dropped happened by its entry's last time, so the count is whole after it.
  const whole = [...dropped].map((entry) => Date.parse(entry.at) + 1);
  return { countedFrom: new Date(Math.max(Date.parse(since), ...whole)).toISOString(), misses };
}

/**
 * Adds what a hook at `at` could not finish. A file that cannot be read is started over, and its
 * `countedFrom` then says from when it counts. Waits at most `waitMs` for another writer.
 */
export async function recordHookDeliveryMisses(
  root: string,
  missed: readonly UnfinishedDelivery[],
  { at, waitMs }: { readonly at: Date; readonly waitMs: number },
): Promise<void> {
  if (missed.length === 0) return;
  const path = resolve(root, HOOK_DELIVERY_MISSES);
  await withPrivateFileLock(
    path,
    async () => {
      const kept = await readHookDeliveryMisses(root).catch((error: unknown) => {
        if (error instanceof HookDeliveryMissesUnreadableError) return null;
        throw error;
      });
      await writePrivateJsonFile(path, {
        schemaVersion: MISSES_FILE_VERSION,
        ...withMisses(kept, missed, at),
      });
    },
    { waitMs },
  );
}

/** How a hook keeps what it could not finish: at what time, within which limits, and where it says
 * that it could not keep it. */
export interface MissKeeping {
  readonly at: Date;
  readonly limits: TerminalHookLimits;
  /** The hook's error stream; undefined where the caller has none. */
  readonly tell: ((line: string) => void) | undefined;
}

/**
 * Keeps what a hook could not finish, once its answer is out. Never throws: where the record cannot
 * be kept either, `tell` says so with the failure's name and code.
 */
export async function keepHookDeliveryMisses(
  root: () => Promise<string>,
  missed: readonly UnfinishedDelivery[],
  { at, limits, tell }: MissKeeping,
): Promise<void> {
  if (missed.length === 0) return;
  try {
    await recordHookDeliveryMisses(await root(), missed, { at, waitMs: limits.missRecord });
  } catch (error) {
    const deliveries = missed.map(({ delivery, cause }) => `${delivery}: ${cause}`).join(", ");
    const reason = failedOpenReplayKind(error);
    tell?.(`${messageText("hookDelivery.missUnrecorded", { reason, deliveries })}\n`);
  }
}

/**
 * Takes back what a hook marked told in an answer that went out without it, so that the next call
 * tells it. One that cannot be taken back is kept as a miss, since no later call will tell it.
 */
export async function takeBackUntold(
  root: string,
  delivery: HookDeliveryName,
  takeBack: (waitMs: number) => Promise<unknown>,
  keeping: MissKeeping,
): Promise<void> {
  try {
    await takeBack(keeping.limits.takeBackLock);
  } catch (error) {
    const { kind, cause } = unfinishedDelivery(delivery, error);
    const untold = { delivery, cause: "not_taken_back", kind: kind ?? cause } as const;
    await keepHookDeliveryMisses(() => Promise.resolve(root), [untold], keeping);
  }
}
