// ADR-0990: before a push or a merge, names the decision records whose code the checkout's commits
// carry while the records still say `proposed`. It calls no model and holds no Git action.
import { resolve } from "node:path";

import { decisionsLeftProposed, decisionsLeftProposedText } from "@lervo/repository-knowledge";
import { readDecisionLanding } from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** What one push or merge may spend on it. */
const DECISION_STATUS_MS = 500;

const UNREADABLE =
  "Lervo could not check in time, or could not read, whether this branch carries code for a decision record that still says `proposed` [decision_status_unreadable]. Check the `Status:` line of the records it implements.";

async function leftProposedText(workingDirectory: string): Promise<string | null> {
  const roots = await resolveTerminalRoots(workingDirectory).catch(() => null);
  // Outside a Lervo repository nothing is checked.
  if (roots === null) return null;
  const deadline = performance.now() + DECISION_STATUS_MS;
  return withinTerminalDeadline(deadline, "decision_status", async () => {
    const { change, records } = await readDecisionLanding(roots.executionRoot, DECISION_STATUS_MS);
    return decisionsLeftProposedText(decisionsLeftProposed(records, change));
  }).catch(() => UNREADABLE);
}

/** The words before a push or a merge, or null when no record was left proposed. */
export async function decisionStatusBeforeAction(input: {
  workingDirectory: string;
  calls: readonly TerminalKnowledgeCall[];
}): Promise<string | null> {
  const directories = new Set(
    input.calls.flatMap((call) =>
      call.kind === "action" && (call.action === "push" || call.action === "merge")
        ? [resolve(input.workingDirectory, call.directory ?? ".")]
        : [],
    ),
  );
  const texts = await Promise.all([...directories].map(leftProposedText));
  const said = new Set(texts.filter((text) => text !== null));
  return said.size === 0 ? null : [...said].join("\n");
}
