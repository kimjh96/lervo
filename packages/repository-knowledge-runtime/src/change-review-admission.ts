import { admittedBackgroundContext } from "./background-provider.js";
import { providerAdmissionHolds } from "./foreground-share.js";
import { knowledgeProviderAdmissionState } from "./provider-admission.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/**
 * Whether the queued change reviews wait for a later cycle: no provider may take the call now, so
 * a review started here would spend an attempt on a refusal. A failure that is no refusal
 * propagates.
 */
export async function changeReviewDeferred(context: ConvergenceRuntimeContext): Promise<boolean> {
  let selected;
  try {
    selected = await admittedBackgroundContext(context);
  } catch (error) {
    if (
      [
        "provider_not_admitted",
        "knowledge_provider_paused",
        "knowledge_capacity_unavailable",
        "knowledge_foreground_yield",
        "knowledge_authority_unavailable",
      ].includes((error as { code: string }).code)
    )
      return true;
    throw error;
  }
  // ADR-0675: a running foreground turn defers the review only once its share is spent.
  return providerAdmissionHolds(
    await knowledgeProviderAdmissionState({
      provider: selected.provider,
      ...(context.admissionDirectory === undefined
        ? {}
        : { directory: context.admissionDirectory }),
    }),
    await context.liveWorkPending(),
  );
}
