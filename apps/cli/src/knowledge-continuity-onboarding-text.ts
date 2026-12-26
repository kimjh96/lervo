import { STOP_KNOWLEDGE_UPKEEP } from "./default-host-policy-adoption.js";
import type { KnowledgeContinuityOnboarding } from "./knowledge-continuity-onboarding.js";

/** How every command that starts upkeep on this host says so. */
export const KNOWLEDGE_UPKEEP_STARTED = `Lervo started background knowledge upkeep for every project on this host. To stop it, run \`${STOP_KNOWLEDGE_UPKEEP}\`; it prints a plan, and \`--apply <policy-id>\` applies it.`;

/** The lines `lervo init` and `lervo repository register` print for background upkeep. */
export function knowledgeContinuityText(result: KnowledgeContinuityOnboarding): string {
  const lines = [
    `knowledge continuity: policy ${result.policy} · delegation ${result.delegation} · owner-host ${result.ownerHost} · service ${result.hostService?.code ?? "unobserved"}`,
    ...(result.findings.length === 0 ? [] : [`knowledge findings: ${result.findings.join(", ")}`]),
    ...(result.policy === "adopted" ? [KNOWLEDGE_UPKEEP_STARTED] : []),
  ];
  return `${lines.join("\n")}\n`;
}
