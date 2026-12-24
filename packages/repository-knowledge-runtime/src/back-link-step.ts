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
import { documentWriteMayLand } from "./freshness-convergence-gate.js";
import { applyReverseHeaderEdits, checkoutHead } from "./freshness-reverse-headers.js";
import { syncedKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import {
  KNOWLEDGE_STORE_MIGRATION_PENDING,
  KNOWLEDGE_STORE_UNREADABLE,
  readKnowledgeOwnerWriteRoute,
} from "./knowledge-write-route.js";

/**
 * - `disabled`: the repository's freshness policy is off, and back links write through its apply path.
 * - `yielded`: a convergence stage is in flight, or the store view is not available to this writer.
 * - `unavailable`: this writer cannot record the candidate events, the relation web could not be
 *   rebuilt (`relation_web_stale`), the repository's knowledge has not moved to the store
 *   (`knowledge_store_migration_pending`), or the store could not be read.
 * - `failed`: the step threw; `message` names why, and the next cycle tries again.
 */
export type BackLinkStepResult =
  | { status: "disabled" | "yielded" }
  | {
      status: "unavailable";
      code:
        | "event_schema_below_freshness"
        | "relation_web_stale"
        | typeof KNOWLEDGE_STORE_MIGRATION_PENDING
        | typeof KNOWLEDGE_STORE_UNREADABLE;
    }
  | { status: "failed"; message: string }
  | { status: "completed"; appliedCount: number; remaining: boolean };

/**
 * Runs when the relation web equals `HEAD` and convergence is not running a stage. The lines apply
 * in the knowledge store view without a commit, and harvest carries them as proposals, so a queued
 * or waiting stage does not keep them back. A repository whose knowledge has not moved to the store
 * gets none, because there each record would be a commit of Lervo's own (ADR-0708).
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
  if (route === null) return { status: "unavailable", code: KNOWLEDGE_STORE_UNREADABLE };
  if (route.route === "repository")
    return { status: "unavailable", code: KNOWLEDGE_STORE_MIGRATION_PENDING };
  if (!documentWriteMayLand(input.convergence)) return { status: "yielded" };
  if (route.route !== "view") {
    const view = await syncedKnowledgeStoreView(storage, input.now);
    if (view === null) return { status: "yielded" };
    target = view.storage;
  }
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
