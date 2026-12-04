// Who acts on a knowledge convergence attention item: the knowledge resident renews continuity and
// ownership itself, and only a missing or rejected credential is the owner's (ADR-0561).
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

/** The owner's notice-only recovery for each Hub credential Lervo cannot create itself. */
const HUB_CREDENTIAL_RECOVERY: Readonly<Record<string, string>> = {
  hub_forbidden:
    "Grant bounded workspace.read and workspace.coordinate for the configured Hub scope",
  hub_unauthorized: "Replace the rejected Hub token for the configured project and destination",
  token_file_unreadable: "Restore owner-only access to the configured Hub token file",
};

/** The knowledge resident renews convergence itself; only a missing credential is the owner's. */
export function knowledgeConvergenceStep(
  item: Extract<
    OperatingAttentionItemV1,
    { kind: "knowledge_convergence_continuity" | "knowledge_convergence_owner" }
  >,
  consequence: string | null,
) {
  // ADR-0561: continuity renews within the installed policy limits; held continuity is Lervo debt.
  if (item.kind === "knowledge_convergence_continuity")
    return {
      actor: "knowledge resident",
      waitingSince: item.observedAt,
      ...continuityAttribution(item.state, consequence),
      inspectCommand: "lervo knowledge convergence doctor --json",
    };
  // ADR-0561: the resident retries ownership coordination; only a credential is the owner's.
  const credential = HUB_CREDENTIAL_RECOVERY[item.failureCode ?? ""];
  return {
    actor: "knowledge resident",
    waitingSince: item.observedAt,
    consequence: credential === undefined ? null : "credentials",
    recommendation: credential ?? "Retry ownership coordination on the next cycle",
    inspectCommand: "lervo knowledge convergence owner status",
  };
}

function continuityAttribution(
  state: string,
  consequence: string | null,
): { consequence: string | null; recommendation: string } {
  return state === "credentials_missing"
    ? {
        consequence: "credentials",
        recommendation: "Issue this project its own Hub credential, or keep it standalone",
      }
    : { consequence, recommendation: "Restore continuity within the installed policy limits" };
}
