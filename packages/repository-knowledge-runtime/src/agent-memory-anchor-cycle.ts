import { resolve } from "node:path";

import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { createAnchorChecker, type PlanLedger } from "@lervo/repository-knowledge";

import { cacheAgentMemoryAnchorStates, residentAnchors } from "./agent-memory-anchors.js";
import { scanGonePaths } from "./agent-memory-paths-gone.js";
import { scanRevertedResults } from "./agent-memory-reverts.js";
import { scanUnusedMemory } from "./agent-memory-unused.js";
import { checkMemoryGrowth } from "./agent-memory-growth.js";
import { moveGrowthWork } from "./agent-memory-growth-work.js";
import { readAgentMemory } from "./agent-memory-store.js";
import { createAnchorProbes } from "./anchor-probes.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The resident's anchor check for agent memory (ADR-0693): at most every 10 minutes, one check of
 * entries' tag anchors serves delivery's stale marks, which read the cached answer. It reads only
 * this host: a pull request is never checked (ADR-0700).
 */
/** How often entries' anchors are checked against the plan and the checkout's tags. */
const ANCHOR_INTERVAL_MS = 10 * 60_000;
const ANCHOR_STATE = ".lervo/state/knowledge/agent-memory";

/** Whether anchors are due for a check, and marks this check when they are. */
async function anchorsDue(root: string, now: Date): Promise<boolean> {
  const state = (await readPrivate(resolve(root, ANCHOR_STATE, "closure.json"))) as {
    checkedAt?: unknown;
  } | null;
  const last = typeof state?.checkedAt === "string" ? Date.parse(state.checkedAt) : NaN;
  if (now.getTime() - last < ANCHOR_INTERVAL_MS) return false;
  await writePrivate(root, ANCHOR_STATE, "closure.json", { checkedAt: now.toISOString() });
  return true;
}

/** Checks the anchors when due, and caches their states. */
export async function checkAgentMemoryAnchors(input: {
  root: string;
  store: KnowledgeStoreStorage;
  /** The project's event store, where the work growth opens is kept. */
  storage: ProjectStorage;
  readPlanLedger: () => PlanLedger;
  now: Date;
}): Promise<void> {
  if (!(await anchorsDue(input.root, input.now))) return;
  // ADR-0693 decision 5: results the base branch reverted go to rest, and wake when restored.
  await scanRevertedResults({ store: input.store, root: input.root, now: input.now });
  // ADR-0726 decision 4: entries whose paths the base branch deleted, or that no session used.
  await scanGonePaths({ store: input.store, root: input.root, now: input.now });
  // A count that throws keeps its state where it was and runs again next cycle; the anchors
  // after it are still checked.
  await scanUnusedMemory({ store: input.store, root: input.root, now: input.now }).catch(
    () => undefined,
  );
  // ADR-0726 decision 4 as amended: memory that grew four weeks in a row is named in the notice,
  // and Lervo opens work for it, which it closes once a week does not grow. It runs after the ways
  // out above, which it reads; a failure retries next step.
  await checkMemoryGrowth({
    root: input.root,
    store: input.store,
    now: input.now,
    work: (judged) =>
      moveGrowthWork({ ...judged, storage: input.storage, root: input.root, now: input.now }),
  }).catch(() => undefined);
  const anchors = residentAnchors((await readAgentMemory(input.store, null)).entries);
  if (anchors.length === 0) return;
  const checkAnchors = createAnchorChecker({
    probes: createAnchorProbes({
      repositoryRoot: input.root,
      readPlanLedger: input.readPlanLedger,
    }),
  });
  await cacheAgentMemoryAnchorStates(input.root, await checkAnchors(anchors), input.now);
}
