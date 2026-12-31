import type { ProcessObservation } from "@lervo/node-runtime";
import { inOneOrder } from "@lervo/name-order-contract";
import { assertRealRuntimeRoot } from "./node-runtime-root-guard.js";
import {
  recoverRuntimeRetirement,
  journalRuntimeRetirement,
  hasRuntimeRetirementJournal,
} from "./node-runtime-retirement-journal.js";
import { randomUUID } from "node:crypto";
import { lstat, rename } from "node:fs/promises";
import { resolve } from "node:path";

import {
  managedRuntimeInventory,
  type RetainedRuntimeDirectory,
} from "./node-runtime-retention-inventory.js";
import { protectedRuntimeReferences } from "./node-runtime-retention-references.js";
import { retentionDetail, type HostRuntimeRetention } from "./host-retention-report.js";
import { isRuntimeLockBusy, withNodeRuntimeRetentionLock } from "./node-runtime-retention-lock.js";
import { nodeRuntimesDirectory, readCurrentNodeRuntime } from "./node-runtime-pointer.js";

export interface RuntimeRetentionPlan {
  disposition: "current" | "safe_apply" | "deferred";
  reason:
    "runtime_retention_current" | "runtime_retention_ready" | "runtime_references_unavailable";
  candidates: RetainedRuntimeDirectory[];
  reclaimableBytes: number;
  keepNewest: typeof RECENT_RUNTIMES_KEPT;
}

export interface RuntimeRetentionOptions {
  homeDirectory?: string;
  platform?: NodeJS.Platform;
  processCommands?: () => Promise<string>;
  observeProcess?: (pid: number) => ProcessObservation;
  /** Epoch milliseconds now; the materialization grace counts back from it. */
  now?: () => number;
}

/**
 * ADR-0665: besides every independently protected consumer, only the newest other runtime stays,
 * as the one before the current runtime.
 */
export const RECENT_RUNTIMES_KEPT = 1;

/**
 * ADR-0665: a runtime materialized this recently always stays. ADR-0579 materializes a launcher
 * before the service definition that names it is written, and a follower pass can run beside an
 * interactive `lervo upgrade`, so the newest two may both be unreferenced for that window.
 */
export const RUNTIME_MATERIALIZATION_GRACE_MILLISECONDS = 60 * 60 * 1000;

/** Pure retention policy: recency is additional to every independently protected consumer. */
export function runtimeRetirementCandidates(
  inventory: RetainedRuntimeDirectory[],
  protectedNames: ReadonlySet<string>,
  materializedSince: number = Number.POSITIVE_INFINITY,
): RetainedRuntimeDirectory[] {
  const others = inventory
    .filter((item) => !protectedNames.has(item.name) && item.modifiedAt < materializedSince)
    .sort((left, right) => right.modifiedAt - left.modifiedAt || inOneOrder(right.name, left.name));
  return others.slice(RECENT_RUNTIMES_KEPT);
}

export async function planNodeRuntimeRetention(
  input: RuntimeRetentionOptions = {},
): Promise<RuntimeRetentionPlan> {
  try {
    const inventory = await managedRuntimeInventory(input.homeDirectory, input.platform);
    if (!inventory.length)
      return {
        disposition: "current",
        reason: "runtime_retention_current",
        candidates: [],
        reclaimableBytes: 0,
        keepNewest: RECENT_RUNTIMES_KEPT,
      };
    const current = await readCurrentNodeRuntime(input.homeDirectory, input.platform);
    if (current === null || !inventory.some((item) => item.name === current))
      throw new Error("Runtime pointer is unavailable.");
    const protectedNames = await protectedRuntimeReferences(input);
    protectedNames.add(current);
    const now = input.now?.() ?? Date.now();
    const candidates = runtimeRetirementCandidates(
      inventory,
      protectedNames,
      now - RUNTIME_MATERIALIZATION_GRACE_MILLISECONDS,
    );
    return {
      disposition: candidates.length ? "safe_apply" : "current",
      reason: candidates.length ? "runtime_retention_ready" : "runtime_retention_current",
      candidates,
      reclaimableBytes: candidates.reduce((sum, item) => sum + item.bytes, 0),
      keepNewest: RECENT_RUNTIMES_KEPT,
    };
  } catch {
    return {
      disposition: "deferred",
      reason: "runtime_references_unavailable",
      candidates: [],
      reclaimableBytes: 0,
      keepNewest: RECENT_RUNTIMES_KEPT,
    };
  }
}

/** Reobserve consumers under the writer lock; only the approved intersection can be detached. */
export async function applyNodeRuntimeRetention(
  approved: RuntimeRetentionPlan,
  input: RuntimeRetentionOptions = {},
): Promise<number> {
  const root = nodeRuntimesDirectory(input.homeDirectory, input.platform);
  if (approved.disposition !== "safe_apply" && !(await hasRuntimeRetirementJournal(root))) return 0;
  return withNodeRuntimeRetentionLock(resolve(root, ".retention.lock"), async () => {
    await recoverRuntimeRetirement(root);
    const current = await planNodeRuntimeRetention(input);
    let removed = 0;
    for (const item of approved.candidates) {
      if (
        !current.candidates.some(
          (candidate) => candidate.name === item.name && candidate.identity === item.identity,
        )
      )
        continue;
      // Consumers can start after planning. Check again immediately before the detach.
      const references = await protectedRuntimeReferences(input);
      if (
        references.has(item.name) ||
        (await readCurrentNodeRuntime(input.homeDirectory, input.platform)) === item.name
      )
        continue;
      await assertRealRuntimeRoot(root, input.platform);
      const path = resolve(root, item.name);
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !item.identity.startsWith(`${info.dev}:${info.ino}:${info.mtimeMs}:`)
      )
        continue;
      const retired = `.retired-${item.name}-${randomUUID()}`;
      await journalRuntimeRetirement(root, item.name, retired);
      await rename(path, resolve(root, retired));
      // rm never follows a symbolic link. An interrupted detach leaves only an unreferenced tree.
      await recoverRuntimeRetirement(root);
      removed++;
    }
    return removed;
  });
}

/**
 * ADR-0665: plans and applies runtime retention as housekeeping after a host upgrade or a follower
 * pass. The plan reads the caller's process snapshot, shared with install retention; the apply
 * still observes again before each detach. It never fails its caller: an observation it cannot
 * complete keeps every runtime and is reported with a short detail.
 */
export async function retainNodeRuntimes(
  input: RuntimeRetentionOptions = {},
  snapshot?: () => Promise<string>,
): Promise<HostRuntimeRetention> {
  try {
    const plan = await planNodeRuntimeRetention(
      snapshot === undefined ? input : { ...input, processCommands: snapshot },
    );
    if (plan.disposition === "deferred")
      return { status: "skipped", reason: "references_unavailable", detail: plan.reason };
    return { status: "ran", removed: await applyNodeRuntimeRetention(plan, input) };
  } catch (error) {
    return {
      status: "skipped",
      reason: isRuntimeLockBusy(error) ? "lock_busy" : "retention_failed",
      detail: retentionDetail(error),
    };
  }
}
