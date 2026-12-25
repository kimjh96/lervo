import {
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  KNOWLEDGE_TURN_QUANTUM_SPENT,
} from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceStage } from "@lervo/schemas";
import type { OutboxStore } from "@lervo/storage-contract";

import { providerAdmissionHolds } from "./foreground-share.js";
import { knowledgeProviderAdmissionState } from "./provider-admission.js";
import { recordForegroundShareWait } from "./provider-admission-database.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/** Host admission refused on these; the stage waits until admission would admit it (ADR-0675). */
const ADMISSION_WAITS = new Set([
  "knowledge_provider_paused",
  "knowledge_capacity_unavailable",
  "knowledge_foreground_yield",
]);

/**
 * The stages that only apply what earlier stages decided and never call a provider. A stage missing
 * here waits for a turn with a call left, which costs a turn but never an unadmitted call.
 */
const STAGES_WITHOUT_PROVIDER_CALL: ReadonlySet<KnowledgeConvergenceStage> = new Set([
  "canonical_integration",
  "normalization_apply",
]);

type ShareWaitContext = Pick<ConvergenceRuntimeContext, "admissionDirectory">;

function convergenceShareWait(context: ShareWaitContext): Promise<void> {
  return recordForegroundShareWait({
    shareClass: "convergence",
    ...(context.admissionDirectory === undefined ? {} : { directory: context.admissionDirectory }),
  });
}

/**
 * Whether a stage settled on a host admission wait still waits (ADR-0675), or `undefined` when its
 * code is no admission wait. A spent turn quantum held nothing, so it never waits (ADR-0752). A
 * stage the running turn's share holds counts as convergence waiting for it (ADR-0755).
 */
export async function admissionWaitHolds(
  context: Pick<ConvergenceRuntimeContext, "provider" | "admissionDirectory" | "liveWorkPending">,
  code: string | null | undefined,
): Promise<boolean | undefined> {
  if (code === KNOWLEDGE_TURN_QUANTUM_SPENT) return false;
  if (!ADMISSION_WAITS.has(code ?? "")) return undefined;
  const admission = await knowledgeProviderAdmissionState({
    provider: context.provider,
    ...(context.admissionDirectory === undefined ? {} : { directory: context.admissionDirectory }),
  });
  const liveWorkPending = await context.liveWorkPending();
  const holds = providerAdmissionHolds(admission, liveWorkPending);
  if (holds && liveWorkPending && !admission.paused) await convergenceShareWait(context);
  return holds;
}

/** Whether a convergence stage is claimable now: queued and neither scheduled later nor leased. */
function convergenceStageDue(
  events: Pick<OutboxStore, "outboxSummary" | "outstandingCount">,
  now: number,
): boolean {
  if (events.outboxSummary === undefined)
    return events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION) > 0;
  const summary = events.outboxSummary(KNOWLEDGE_CONVERGENCE_DESTINATION);
  return [summary.earliestAvailableAt, summary.earliestLeaseExpiresAt].some(
    (at) => at !== null && Date.parse(at) <= now,
  );
}

/**
 * ADR-0752 asks this before every convergence stage: the turn must still have its provider call,
 * unless the stage makes none.
 * When earlier work of the turn spent it while a stage is due and a foreground turn runs, the
 * stage waits for the share without asking admission, so it says so here (ADR-0755).
 */
export async function convergenceStageAdmitted(
  context: Pick<ConvergenceRuntimeContext, "admissionDirectory" | "liveWorkPending"> & {
    providerQuantum?: { remaining: number };
  },
  events: Pick<OutboxStore, "outboxSummary" | "outstandingCount">,
  stage: KnowledgeConvergenceStage | null,
): Promise<boolean> {
  if (stage !== null && STAGES_WITHOUT_PROVIDER_CALL.has(stage)) return true;
  if (context.providerQuantum === undefined || context.providerQuantum.remaining > 0) return true;
  if (convergenceStageDue(events, Date.now()) && (await context.liveWorkPending()))
    await convergenceShareWait(context);
  return false;
}
