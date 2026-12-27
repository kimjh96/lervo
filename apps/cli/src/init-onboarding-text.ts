import { repositoryReleaseCommand } from "@lervo/repository-registry";

import { isOwnerHold } from "./held-effect-debt.js";
import type { OnboardingResult } from "./init-onboarding.js";

/** Why a stage waits and what moves it: the owner's release, or Lervo's own retry. */
function pendingReason(reason: string, repositoryRoot: string): string {
  return isOwnerHold(reason)
    ? `the owner holds it: ${reason}; ${repositoryReleaseCommand(repositoryRoot)} ends the hold`
    : `Lervo debt: ${reason}; lervo upgrade --apply retries it, no owner action`;
}

/** The lines `lervo init` prints for its knowledge stages. */
export function onboardingText(result: OnboardingResult, repositoryRoot: string): string {
  const { pendingStage, debtReason } = result;
  const reason = debtReason === undefined ? "" : ` (${pendingReason(debtReason, repositoryRoot)})`;
  return `${[
    `Onboarding: ${result.status}`,
    `completed: ${result.completedStages.join(", ")}`,
    ...(pendingStage === null ? [] : [`pending: ${pendingStage}${reason}`]),
  ].join("\n")}\n`;
}
