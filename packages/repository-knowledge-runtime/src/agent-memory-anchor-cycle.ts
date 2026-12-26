import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { createAnchorChecker, type PlanLedger } from "@lervo/repository-knowledge";

import { cacheAgentMemoryAnchorStates, residentAnchors } from "./agent-memory-anchors.js";
import { scanGonePaths } from "./agent-memory-paths-gone.js";
import { scanRevertedResults } from "./agent-memory-reverts.js";
import { scanUnusedMemory } from "./agent-memory-unused.js";
import { checkMemoryGrowth } from "./agent-memory-growth.js";
import { moveGrowthWork } from "./agent-memory-growth-work.js";
import { readAgentMemory } from "./agent-memory-store.js";
import {
  runAgentMemoryStep,
  type AgentMemoryStep,
  type AgentMemoryStepUnkept,
} from "./agent-memory-step-failures.js";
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
  const state = (await readPrivate(root, ANCHOR_STATE, "closure.json")) as {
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
  unkept: AgentMemoryStepUnkept;
}): Promise<void> {
  if (!(await anchorsDue(input.root, input.now))) return;
  const { root, store, now } = input;
  // Each step runs here: a failure is kept where the owner and agents see it, the next check runs
  // the step again, and the steps after it still run.
  const step = <T>(
    name: AgentMemoryStep,
    run: () => Promise<T>,
    failed?: (value: T) => string | null,
  ) => runAgentMemoryStep({ root, step: name, now, run, failed, unkept: input.unkept });
  const scanFailed = ({ status }: { status: string }) =>
    status === "failed" || status === "git_failed" ? status : null;
  // ADR-0693 decision 5: results the base branch reverted go to rest, and wake when restored.
  await step("reverts", () => scanRevertedResults({ store, root, now }), scanFailed);
  // ADR-0726 decision 4: entries whose paths the base branch deleted, or that no session used.
  await step("paths_gone", () => scanGonePaths({ store, root, now }), scanFailed);
  await step("unused", () => scanUnusedMemory({ store, root, now }));
  // ADR-0726 decision 4 as amended: memory that grew four weeks in a row is named in the notice,
  // and Lervo opens work for it, which it closes once a week does not grow. It runs after the ways
  // out above, which it reads.
  await step(
    "growth",
    () =>
      checkMemoryGrowth({
        root,
        store,
        now,
        work: (judged) => moveGrowthWork({ ...judged, storage: input.storage, root, now }),
      }),
    ({ unsent, work }) => growthFailure(unsent, work),
  );
  await step("anchors", async () => {
    const anchors = residentAnchors((await readAgentMemory(store, null)).entries);
    if (anchors.length === 0) return;
    const checkAnchors = createAnchorChecker({
      probes: createAnchorProbes({ repositoryRoot: root, readPlanLedger: input.readPlanLedger }),
    });
    await cacheAgentMemoryAnchorStates(root, await checkAnchors(anchors), now);
  });
}

/**
 * The first agent whose growth notice the journal did not keep, as `agent: code`, else the first
 * whose growth work failed or found no maintainer, as `agent: status code`. An unsent notice also
 * keeps that agent's work from opening, so it is the failure to name first.
 */
function growthFailure(
  unsent: Record<string, string>,
  work: Record<string, object>,
): string | null {
  for (const [agentId, code] of Object.entries(unsent)) return `${agentId}: ${code}`;
  for (const [agentId, outcome] of Object.entries(work)) {
    const { status, code } = outcome as { status?: unknown; code?: unknown };
    if (status === "failed" || status === "maintainer_unknown")
      return `${agentId}: ${status} ${typeof code === "string" ? code : ""}`.trimEnd();
  }
  return null;
}
