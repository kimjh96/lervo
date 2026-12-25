// ADR-0852, section 3: the day report's lines on each agent's own instructions, apart from the
// owner rules. A report written before Lervo judged them says so, never that none was broken.
import type { OwnerRuleDayReport } from "@lervo/repository-knowledge-runtime";

import { turnJudgeCountText } from "./turn-judge-count-text.js";

const HEADING = "Each agent's own instructions (ADR-0852)";

/** The day report's instruction lines. */
export function agentInstructionLines(section: OwnerRuleDayReport["instructions"]): string[] {
  if (section === undefined) return [`${HEADING}: not recorded when this report was written.`];
  const unknown =
    section.turnsWithoutAgent === 0
      ? []
      : [
          `  ${section.turnsWithoutAgent} turns name no agent, so they were judged against no agent's instructions.`,
        ];
  if (section.agents.length === 0) return [`${HEADING}: no turn was given any.`, ...unknown];
  return [
    `${HEADING}:`,
    ...section.agents.flatMap((agent) => [
      `  ${agent.agentId}: broken in ${agent.brokenTurns} of ${agent.turns} turns given them`,
      ...agent.instructions.map(
        (row) => `    ${row.instructionId}: ${turnJudgeCountText(row.turnJudge)}`,
      ),
    ]),
    ...unknown,
  ];
}
