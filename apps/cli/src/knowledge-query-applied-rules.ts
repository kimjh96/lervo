// The applied owner rules in the text answer of `lervo knowledge query`.
import type { prepareAppliedInstructionContext } from "@lervo/repository-context";

import { ruleFolderRetired } from "./store-owner-rules.js";

type AppliedInstructions = Awaited<ReturnType<typeof prepareAppliedInstructionContext>>;

/** Where one rule stands in full: the store's reader once the rule folder is gone. */
async function whereRulesAre(repositoryRoot: string): Promise<string> {
  return (await ruleFolderRetired(repositoryRoot))
    ? "with `lervo knowledge rules show <rule-id>` (`lervo knowledge rules` lists the IDs)"
    : "in docs/instructions/generated/";
}

/**
 * How many owner rules apply, and the rules or where they are. In an open turn the session's hooks
 * give it each rule in full before what the rule covers (ADR-0719), so the answer only says where
 * to read them: a provider cuts a long answer to its start, and even their names grow with every
 * new rule. Anywhere else nothing delivers them, so they are here in full.
 */
export async function appliedRuleLines(input: {
  repositoryRoot: string;
  instructions: AppliedInstructions;
  inOpenTurn: boolean;
}): Promise<string[]> {
  const { report, context, sections } = input.instructions;
  const lines = [
    `Applied owner instructions: ${report.status}; ${report.preparedCount} complete clauses prepared; ${report.omittedCount ?? "unknown"} omitted; provider delivery unobserved.`,
  ];
  const where = await whereRulesAre(input.repositoryRoot);
  if (report.status !== "complete")
    lines.push(
      `Inspect each applicable rule in full ${where}; use --path for known targets. Keep conditions and exceptions intact.`,
    );
  if (sections.length === 0) return lines;
  if (!input.inOpenTurn) return [...lines, context];
  return [...lines, `This session's hooks deliver these rules in full; read one again ${where}.`];
}
