// ADR-0990: before a push or a merge, names the decision records whose code the checkout's commits
// carry while the records still say `proposed`. It calls no model and holds no Git action.
import { resolve } from "node:path";

import { decisionsLeftProposed, decisionsLeftProposedText } from "@lervo/repository-knowledge";
import { readDecisionLanding } from "@lervo/repository-knowledge-runtime";

import { TerminalHookFailure, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";

/** What one push or merge may spend on it. */
const DECISION_STATUS_MS = 500;

const CHECK_BY_HAND = "Check the `Status:` line of the records this branch implements.";

/** What is said when nobody knows whether a record was left proposed: out of time, or why not. */
function uncheckedText(error: unknown, outOfTime: boolean): string {
  if (outOfTime)
    return `Lervo did not finish checking within ${DECISION_STATUS_MS} ms whether this branch carries code for a decision record that still says \`proposed\` [decision_status_timeout]. ${CHECK_BY_HAND}`;
  // A failed Git command puts what Git said on the last line of its message.
  const reason = (error instanceof Error ? error.message : String(error)).trim().split("\n").at(-1);
  return `Lervo could not read whether this branch carries code for a decision record that still says \`proposed\` [decision_status_unreadable]: ${reason} ${CHECK_BY_HAND}`;
}

async function leftProposedText(workingDirectory: string): Promise<string | null> {
  const deadline = performance.now() + DECISION_STATUS_MS;
  try {
    return await withinTerminalDeadline(deadline, "decision_status", async () => {
      const root = await enclosingRepositoryRoot(workingDirectory);
      // Outside a Lervo repository nothing is checked.
      if (root === null) return null;
      const { change, records } = await readDecisionLanding(root, DECISION_STATUS_MS);
      return decisionsLeftProposedText(decisionsLeftProposed(records, change));
    });
  } catch (error) {
    // The deadline's timer may fire just before the clock reaches it.
    return uncheckedText(
      error,
      error instanceof TerminalHookFailure || performance.now() >= deadline,
    );
  }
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
