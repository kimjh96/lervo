import { resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { createAnchorChecker, type PlanLedger } from "@lervo/repository-knowledge";

import { cacheAgentMemoryAnchorStates, residentAnchors } from "./agent-memory-anchors.js";
import { scanRevertedResults } from "./agent-memory-reverts.js";
import { closeFulfilledCommitments } from "./agent-memory-closure.js";
import { readAgentMemory, type AgentMemoryEvidenceCheck } from "./agent-memory-store.js";
import { createAnchorProbes } from "./anchor-probes.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The resident's anchor check for agent memory (ADR-0693): at most every 10 minutes, one check of
 * entries' pull request and tag anchors and commitments' closes serves both delivery's stale
 * marks, which read the cached answer, and commitment closure. It reads only this host: a pull
 * request is never checked (ADR-0700).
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

/** Checks the anchors when due, caches their states, and closes fulfilled commitments. */
export async function checkAgentMemoryAnchors(input: {
  root: string;
  store: KnowledgeStoreStorage;
  readPlanLedger: () => PlanLedger;
  checkEvidence: AgentMemoryEvidenceCheck;
  now: Date;
}): Promise<number> {
  if (!(await anchorsDue(input.root, input.now))) return 0;
  // ADR-0693 decision 5: results the base branch reverted go to rest, and wake when restored.
  await scanRevertedResults({ store: input.store, root: input.root, now: input.now });
  const anchors = residentAnchors((await readAgentMemory(input.store, null)).entries);
  if (anchors.length === 0) return 0;
  const checkAnchors = createAnchorChecker({
    probes: createAnchorProbes({
      repositoryRoot: input.root,
      readPlanLedger: input.readPlanLedger,
    }),
  });
  const states = await checkAnchors(anchors);
  await cacheAgentMemoryAnchorStates(input.root, states, input.now);
  return closeFulfilledCommitments({
    storage: input.store,
    checkAnchors: async () => states,
    checkEvidence: input.checkEvidence,
    now: input.now,
  });
}
