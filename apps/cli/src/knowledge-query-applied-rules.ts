// The applied owner rules in the text answer of `lervo knowledge query`.
import { basename } from "node:path";

import type { prepareAppliedInstructionContext } from "@lervo/repository-context";
import { knowledgeRuleTitle } from "@lervo/repository-knowledge";

import { ruleFolderRetired } from "./store-owner-rules.js";

type AppliedInstructions = Awaited<ReturnType<typeof prepareAppliedInstructionContext>>;

/** Where to read the full rules: the store's reader once the rule folder is gone. */
async function whereRulesAre(repositoryRoot: string): Promise<string> {
  return (await ruleFolderRetired(repositoryRoot))
    ? "with `lervo knowledge rules show <rule-id>`"
    : "in docs/instructions/generated/";
}

/** A prepared rule by its ID and title. */
function ruleNameLine({ path, text }: AppliedInstructions["sections"][number]): string {
  const title = knowledgeRuleTitle(text.slice(text.indexOf("\n") + 1));
  return `- ${basename(path, ".md")}${title === null ? "" : `: ${title}`}`;
}

/**
 * How many owner rules apply, and the rules. In an open turn the session's hooks give it each
 * rule in full before what the rule covers (ADR-0719), so the answer names them and keeps its
 * room for what was asked; anywhere else nothing delivers them, so they are here in full.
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
      `Inspect applicable full rules ${where}; use --path for known targets. Keep conditions and exceptions intact.`,
    );
  if (sections.length === 0) return lines;
  if (!input.inOpenTurn) return [...lines, context];
  return [
    ...lines,
    `This session's hooks deliver each of these rules in full; read one now ${where}.`,
    ...sections.map(ruleNameLine),
  ];
}
