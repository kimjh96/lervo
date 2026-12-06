// Who acts on a workstream approval, decision, or blocker in the operating attention report.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

/**
 * ADR-0561: a recorded approval is Lervo debt; the working agent cross-checks the effect, makes it
 * reversible, applies it, and reports it instead of waiting for the owner. A decision goes to the
 * principal proxy; a blocker stays with the working agent.
 */
export function workstreamStep(
  item: Extract<
    OperatingAttentionItemV1,
    { kind: "workstream_approval" | "workstream_decision" | "workstream_blocker" }
  >,
  recovery: string,
  /** The report's own inspect command, which a blocker keeps. */
  attention: string,
): { actor: string; recommendation: string; inspectCommand: string } {
  const current = "lervo workstream current --context";
  if (item.kind === "workstream_approval")
    return {
      actor: "working agent",
      recommendation: `Cross-check, back up, and apply ${item.approvalId}, then report it`,
      inspectCommand: current,
    };
  if (item.kind === "workstream_decision")
    return {
      actor: "principal proxy",
      recommendation: item.recommendedChoiceId ?? "Classify the consequence before escalation",
      inspectCommand: current,
    };
  return { actor: "working agent", recommendation: recovery, inspectCommand: attention };
}
