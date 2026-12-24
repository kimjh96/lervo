import { STOP_KNOWLEDGE_UPKEEP } from "./default-host-policy-adoption.js";
import type { KnowledgeContinuityOnboarding } from "./knowledge-continuity-onboarding.js";

/** The lines `lervo init` and `lervo repository register` print for background upkeep. */
export function knowledgeContinuityText(result: KnowledgeContinuityOnboarding): string {
  const lines = [
    `knowledge continuity: policy ${result.policy} · delegation ${result.delegation} · owner-host ${result.ownerHost} · service ${result.hostService?.code ?? "unobserved"}`,
    ...(result.findings.length === 0 ? [] : [`knowledge findings: ${result.findings.join(", ")}`]),
    ...(result.policy === "adopted"
      ? [
          `Lervo started background knowledge upkeep for every project on this host. To stop it, run \`${STOP_KNOWLEDGE_UPKEEP}\`; it prints a plan, and \`--apply <policy-id>\` applies it.`,
        ]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}
