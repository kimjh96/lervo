import type { ConvergenceOwnerVerdict } from "@lervo/repository-knowledge-runtime";

const STATUS_COMMAND = "lervo knowledge convergence owner status";

/** ADR-0694: an operator-written owner file that still names the retired Hub. */
export function convergenceOwnerHubRetired(verdict: ConvergenceOwnerVerdict): boolean {
  return verdict.role === "unverifiable" && verdict.reason === "convergence_owner_hub_retired";
}

/** The exact next step for a non-owning verdict; null when nothing is needed. */
export function convergenceOwnerRemediation(verdict: ConvergenceOwnerVerdict): string | null {
  if (verdict.role === "contended")
    return "Another host commits background knowledge for this repository too. Lervo runs on one host (ADR-0694): stop knowledge maintenance on the other host.";
  if (verdict.role !== "unverifiable") return null;
  if (convergenceOwnerHubRetired(verdict))
    return `This host's owner configuration was written by hand and still names the retired Hub (ADR-0694), so background knowledge here is read-only. Lervo never rewrites a hand-written file: remove .lervo/state/knowledge/convergence-owner-host.json, and the resident writes a standalone one at its next reconciliation. Then run ${STATUS_COMMAND}.`;
  if (verdict.reason === "convergence_owner_host_invalid")
    return `This host's owner configuration is invalid. Fix .lervo/state/knowledge/convergence-owner-host.json, or remove it and the resident derives it again. Then run ${STATUS_COMMAND}.`;
  // A fence an earlier release wrote can still carry a Hub failure cause until the next cycle.
  return `This host cannot prove it owns background knowledge convergence. The resident observes ownership again on its next cycle; inspect it with ${STATUS_COMMAND}.`;
}
