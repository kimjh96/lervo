// What provider hooks could not finish telling, kept after the answer is out in one private file per
// repository (rule_71ba2fb3). The attention report shows the last day as `hook_delivery_unfinished`;
// the file keeps a week, so the misses of an installed version can be counted. It holds no text,
// path, or session.
import { resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";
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
/** The newest misses the file keeps; past it, `countedFrom` moves to the oldest one kept. */
export const MAXIMUM_HOOK_DELIVERY_MISSES = 512;
const MAXIMUM_BYTES = 256 * 1024;
const MAXIMUM_KIND_CHARACTERS = 120;

export interface HookDeliveryMiss extends UnfinishedDelivery {
  readonly at: string;
}

export interface HookDeliveryMisses {
  /** Every miss since then is in `misses`; earlier ones are unknown, not absent. */
  readonly countedFrom: string;
  /** Oldest first. */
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
    isTime(entry.at) &&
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

/** `kept` with `missed` at `at`, within the file's bounds. */
function withMisses(
  kept: HookDeliveryMisses | null,
  missed: readonly UnfinishedDelivery[],
  at: Date,
): HookDeliveryMisses {
  const all = [
    ...(kept?.misses ?? []),
    ...missed.map(({ delivery, cause, kind }) => ({
      at: at.toISOString(),
      delivery,
      cause,
      kind: kind === null ? null : kind.slice(0, MAXIMUM_KIND_CHARACTERS),
    })),
  ];
  const from = at.getTime() - HOOK_DELIVERY_MISS_RETENTION_MS;
  const recent = all.filter((miss) => Date.parse(miss.at) >= from);
  const misses = recent.slice(-MAXIMUM_HOOK_DELIVERY_MISSES);
  const countedFrom =
    misses.length < recent.length
      ? misses[0]!.at
      : new Date(Math.max(from, Date.parse(kept?.countedFrom ?? at.toISOString()))).toISOString();
  return { countedFrom, misses };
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
      await writePrivateJsonFile(path, { schemaVersion: 1, ...withMisses(kept, missed, at) });
    },
    { waitMs },
  );
}

/**
 * Takes back what a hook marked told in an answer that went out without it, so that the next call
 * tells it. One that cannot be taken back is recorded, since no later call will tell it.
 */
export async function takeBackUntold(
  root: string,
  delivery: HookDeliveryName,
  takeBack: (waitMs: number) => Promise<unknown>,
  { at, limits }: { readonly at: Date; readonly limits: TerminalHookLimits },
): Promise<void> {
  try {
    await takeBack(limits.takeBackLock);
  } catch (error) {
    const { kind, cause } = unfinishedDelivery(delivery, error);
    await recordHookDeliveryMisses(
      root,
      [{ delivery, cause: "not_taken_back", kind: kind ?? cause }],
      { at, waitMs: limits.missRecord },
    );
  }
}

/**
 * Keeps what a hook could not finish, once its answer is out. Never throws: where the record cannot
 * be kept either, `tell` says so with the failure's name and code.
 */
export async function keepHookDeliveryMisses(
  root: () => Promise<string>,
  missed: readonly UnfinishedDelivery[],
  {
    at,
    limits,
    tell,
  }: {
    readonly at: Date;
    readonly limits: TerminalHookLimits;
    readonly tell: ((line: string) => void) | undefined;
  },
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
