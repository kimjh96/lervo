import type {
  PreparedTerminalTurnExpectation,
  TerminalLifecycleInspection,
} from "./terminal-hook-contract.js";
import {
  latestTerminalTurnDeclaration,
  terminalDeliberationDeclarationMatches,
} from "./terminal-turn-observation.js";

/**
 * Judges the declaration a changed turn owes: whether it is there, names the current revision, and
 * its dispositions hold. Knowledge is inspected only for a declaration that claims it is settled.
 */
export function inspectTurnDeclaration(
  events: Parameters<typeof latestTerminalTurnDeclaration>[0],
  expected: Pick<PreparedTerminalTurnExpectation, "contextEventId" | "observationId" | "provider">,
  currentRevision: string,
): { issues: TerminalLifecycleInspection["issues"]; knowledgeInspectionRequired: boolean } {
  const redeclare = `lervo terminal declare --provider ${expected.provider} --observation ${expected.observationId} --stdin`;
  const declaration = latestTerminalTurnDeclaration(
    events,
    expected.contextEventId,
    expected.provider,
  );
  if (declaration === null)
    return {
      issues: [{ code: "turn_declaration_missing", command: redeclare }],
      knowledgeInspectionRequired: false,
    };
  const issues: TerminalLifecycleInspection["issues"] = [];
  const { repositoryRevision, canonicalizationDisposition, knowledgeDisposition } =
    declaration.payload;
  const revisionCurrent = repositoryRevision === currentRevision;
  if (!revisionCurrent) issues.push({ code: "turn_declaration_stale", command: redeclare });
  if (canonicalizationDisposition === "not_applicable_read_only")
    issues.push({
      code: "canonicalization_disposition_invalid",
      command: "review canonical repository sources and redeclare the turn",
    });
  if (knowledgeDisposition === "not_applicable_read_only")
    issues.push({
      code: "knowledge_disposition_invalid",
      command: "run lervo migrate knowledge and redeclare the turn",
    });
  // ADR-0561: no declaration waits for the owner. `pending_background` (and a stored
  // `pending_user_approval`) leaves lifecycle work to Lervo's background reviewer, which
  // reports it in attention; the background canonical reviewer resolves any candidate.
  const deliberationCurrent = terminalDeliberationDeclarationMatches(events, declaration.payload);
  if (!deliberationCurrent)
    issues.push({
      code: "deliberation_declaration_invalid",
      command: "complete or accurately redeclare the requested deliberation lifecycle",
    });
  return {
    issues,
    knowledgeInspectionRequired:
      revisionCurrent &&
      knowledgeDisposition !== "not_applicable_read_only" &&
      knowledgeDisposition !== "pending_background" &&
      knowledgeDisposition !== "pending_user_approval" &&
      deliberationCurrent,
  };
}
