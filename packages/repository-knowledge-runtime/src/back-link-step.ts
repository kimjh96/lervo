// ADR-0852 section 7: back-link repair is a resident step of its own. It writes the reverse header
// lines the decision records already imply (ADR-0631), so it makes no judgment and spends no model
// call. Inside the freshness cycle it ran only when convergence was parked and the cycle's fence
// had moved, after a whole-repository observation; the missing lines then stayed missing for weeks.
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
  readRelationWebStore,
  refreshRelationWeb,
  RELATION_WEB_STATE_PATH,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { FRESHNESS_EVENT_SCHEMA_VERSION } from "./freshness-events.js";
import { documentFreshnessMayRun } from "./freshness-convergence-gate.js";
import { applyReverseHeaderEdits, checkoutHead } from "./freshness-reverse-headers.js";
import { syncedKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

/**
 * - `disabled`: the repository's freshness policy is off, and back links write through its apply path.
 * - `yielded`: a convergence stage is in flight, or the store view is not available to this writer.
 * - `unavailable`: this writer cannot record the candidate events, or the relation web could not
 *   be rebuilt (`relation_web_stale`).
 * - `failed`: the step threw; `message` names why, and the next cycle tries again.
 */
export type BackLinkStepResult =
  | { status: "disabled" | "yielded" }
  | { status: "unavailable"; code: "event_schema_below_freshness" | "relation_web_stale" }
  | { status: "failed"; message: string }
  | { status: "completed"; appliedCount: number; remaining: boolean };

/** A stage is mid-flight, or its transaction needs recovery before anything writes the view. */
const STAGE_IN_FLIGHT: ReadonlySet<KnowledgeConvergenceStatus["state"]> = new Set([
  "running",
  "recovery_required",
]);

/**
 * Runs when the relation web equals `HEAD` and convergence is not running a stage. Under `store`
 * authority the lines apply in the knowledge store view without a commit, and harvest carries them
 * as proposals, so a queued or waiting stage does not keep them back. Under repository authority
 * each record is a commit that moves `HEAD`, so there the step keeps the freshness gate: it never
 * lands between an ADR-0465 batch-boundary commit and the stage that commit queued.
 */
export async function runBackLinkStep(input: {
  storage: ProjectStorage;
  now(): Date;
  convergence: Pick<KnowledgeConvergenceStatus, "state">;
}): Promise<BackLinkStepResult> {
  const { storage } = input;
  if ((storage.writableEventSchemaVersion ?? 1) < FRESHNESS_EVENT_SCHEMA_VERSION)
    return { status: "unavailable", code: "event_schema_below_freshness" };
  const route = await readKnowledgeOwnerWriteRoute(storage.paths.repositoryRoot).catch(() => null);
  let target = storage;
  if (route?.route === "store") {
    if (STAGE_IN_FLIGHT.has(input.convergence.state)) return { status: "yielded" };
    const view = await syncedKnowledgeStoreView(storage, input.now);
    if (view === null) return { status: "yielded" };
    target = view.storage;
  } else if (!documentFreshnessMayRun(input.convergence)) return { status: "yielded" };
  const root = target.paths.repositoryRoot;
  const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(root));
  if (!policy.enabled) return { status: "disabled" };
  if (!(await relationWebAtHead(root, input.now())))
    return { status: "unavailable", code: "relation_web_stale" };
  const applied = await applyReverseHeaderEdits({
    context: { storage: target, now: input.now },
    policy,
  });
  return { status: "completed", ...applied };
}

/**
 * The stored web when it describes `HEAD`; otherwise one incremental rebuild, which reads again
 * only documents whose content changed. The rebuild keeps the stored command catalog.
 */
async function relationWebAtHead(root: string, now: Date): Promise<boolean> {
  const web = readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  const head = await checkoutHead(root);
  if (web !== null && head !== null && web.observedRevision === head) return true;
  return (await refreshRelationWeb(root, { commands: "stored", now })).status === "current";
}
