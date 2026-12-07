import { KNOWLEDGE_TURN_QUANTUM_SPENT } from "@lervo/repository-knowledge";

import { providerAdmissionHolds } from "./foreground-share.js";
import { knowledgeProviderAdmissionState } from "./provider-admission.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/** Host admission refused on these; the stage waits until admission would admit it (ADR-0675). */
const ADMISSION_WAITS = new Set([
  "knowledge_provider_paused",
  "knowledge_capacity_unavailable",
  "knowledge_foreground_yield",
]);

/**
 * Whether a stage settled on a host admission wait still waits (ADR-0675), or `undefined` when its
 * code is no admission wait. A spent turn quantum held nothing, so it never waits (ADR-0752).
 */
export async function admissionWaitHolds(
  context: ConvergenceRuntimeContext,
  code: string | null | undefined,
): Promise<boolean | undefined> {
  if (code === KNOWLEDGE_TURN_QUANTUM_SPENT) return false;
  if (!ADMISSION_WAITS.has(code ?? "")) return undefined;
  const admission = await knowledgeProviderAdmissionState({
    provider: context.provider,
    ...(context.admissionDirectory === undefined ? {} : { directory: context.admissionDirectory }),
  });
  return providerAdmissionHolds(admission, await context.liveWorkPending());
}
