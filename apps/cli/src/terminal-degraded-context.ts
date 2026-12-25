import { openProjectStorage } from "@lervo/project-storage";
import { loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";

import { TERMINAL_AGENTS_POINTER } from "./terminal-compact-format.js";
import { capContextBytes } from "./terminal-context-budget.js";
import {
  TERMINAL_HOOK_BUDGET_MS,
  TerminalHookFailure,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";
import { terminalPublicationInstruction } from "./terminal-publication-instruction.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

/**
 * ADR-0719: a prompt whose hook failed carries no owner rule rather than part of them, and says
 * so. Session-start part handlers and tool calls deliver every rule that applies to every action
 * in full; nothing here chooses rules under a byte budget or in ID order.
 */
export const DEGRADED_OWNER_RULES_LINE =
  "Owner rules: this prompt's answer carries none rather than part of them. Every rule that applies to every action still reaches you in full; read them all now with `lervo knowledge rules` and `lervo knowledge rules show <rule-id>`.";

/**
 * A failed prompt hook's base lines: independent local reads; no snapshot, freshness check, quality
 * recording, or provider call. It names the owner rules it does not carry.
 */
export async function prepareTerminalBaseContext(
  root: string,
  remainingBudgetDeadline = performance.now() + TERMINAL_HOOK_BUDGET_MS,
  checkoutRoot: string = root,
): Promise<string[]> {
  const [pointer, ...rest] = (
    await prepareTerminalBaseParts(root, remainingBudgetDeadline, checkoutRoot)
  ).lines;
  return [pointer ?? TERMINAL_AGENTS_POINTER, DEGRADED_OWNER_RULES_LINE, ...rest];
}

/**
 * The base lines. `abandoned` says a read reached the deadline: its work may still be running,
 * and `reads` resolves once every read this started has ended. `complete` says every read finished
 * in time. The policy and store come from the repository at `root`; the workstream is the one
 * `checkoutRoot`'s branch continues, which a linked worktree passes. No owner rule is read here:
 * knowledge delivery brings them (ADR-0687, ADR-0719).
 */
/** Said when the base block shows only the headline; the restored working state replaces it (ADR-0726). */
export const WORKSTREAM_NOT_INSPECTED =
  "Workstream freshness was not inspected; next actions, blockers, decisions, and approvals are not presented as current.";

export async function prepareTerminalBaseParts(
  root: string,
  remainingBudgetDeadline: number,
  checkoutRoot: string = root,
): Promise<{
  lines: string[];
  abandoned: boolean;
  complete: boolean;
  reads: Promise<void>;
}> {
  const deadline = Math.min(
    remainingBudgetDeadline,
    performance.now() + TERMINAL_HOOK_BUDGET_MS / 6,
  );
  const started: Promise<unknown>[] = [];
  const read = <T>(operation: () => Promise<T>) =>
    withinTerminalDeadline(deadline, "base_context", () => {
      const work = operation();
      started.push(work);
      return work;
    });
  const [publication, workstream] = await Promise.allSettled([
    read(async () =>
      terminalPublicationInstruction(
        (await loadRepositoryKnowledgePolicy(root)).publication.language,
      ),
    ),
    read(async () => {
      const storage = await openProjectStorage(root);
      try {
        return await verifiedCurrentWorkstream(storage, checkoutRoot);
      } finally {
        await storage.close();
      }
    }),
  ]);
  const results = [publication, workstream];
  const abandoned = results.some(
    (result) =>
      result.status === "rejected" &&
      result.reason instanceof TerminalHookFailure &&
      result.reason.code === "hook_deadline_exceeded",
  );
  const complete = results.every((result) => result.status === "fulfilled");
  const reads = Promise.allSettled(started).then(() => undefined);
  const lines = [TERMINAL_AGENTS_POINTER];
  if (publication.status === "fulfilled") lines.push(publication.value);
  if (workstream.status === "fulfilled" && workstream.value !== null) {
    const snapshot = workstream.value;
    lines.push(
      `Lervo workstream: ${capContextBytes(snapshot.title, 200)} (revision ${snapshot.revision}).`,
      WORKSTREAM_NOT_INSPECTED,
      "If this turn changes repository-authored bytes, record the next bounded revision with `lervo workstream update --actor agent --provider <current-provider> --patch <json> --apply-now`; never ask the user to run bookkeeping.",
    );
  }
  return { lines, abandoned, complete, reads };
}
