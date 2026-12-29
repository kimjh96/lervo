import { openProjectStorage } from "@lervo/project-storage";
import { loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";

import { TERMINAL_AGENTS_POINTER } from "./terminal-compact-format.js";
import { capContextBytes } from "./terminal-context-budget.js";
import {
  TERMINAL_HOOK_BUDGET_MS,
  TerminalHookFailure,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";
import type { LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import { terminalPublicationInstruction } from "./terminal-publication-instruction.js";
import { terminalStartFailure, type TerminalStartFailure } from "./terminal-start-failures.js";
import { WORKSTREAM_UNVERIFIED } from "./workstream-problem.js";
import { inspectRecordedWorkstream } from "./workstream-first-history.js";

/**
 * ADR-0719: a prompt answered without its prepared context never carries part of the owner rules,
 * and says what it carries. This line stands where the rules for every reply could not be read.
 * Session-start part handlers and tool calls deliver every rule that applies to every action in
 * full; nothing here chooses rules under a byte budget or in ID order.
 */
export const DEGRADED_OWNER_RULES_LINE =
  "Owner rules: this prompt's answer carries none rather than part of them. Every rule that applies to every action still reaches you in full; read them all now with `lervo knowledge rules` and `lervo knowledge rules show <rule-id>`.";

/**
 * Says which owner rules an answer without its prepared context carries: the ending's, in full or by
 * title as the ending has them, or none.
 */
export function fallbackOwnerRulesLine(ending: LoadedEveryReplyEnding | null): string {
  if (ending === null) return DEGRADED_OWNER_RULES_LINE;
  const carried = ending.ruleForms.every(({ form }) => form === "full") ? "in full" : "by title";
  return `Owner rules: this prompt's answer ends with the rules for every reply ${carried}, as Lervo knowledge v${ending.version} has them, and carries no other rule. Every other rule that applies to every action still reaches you in full; read them all now with \`lervo knowledge rules\` and \`lervo knowledge rules show <rule-id>\`.`;
}

/**
 * A failed prompt hook's base lines: independent local reads; no snapshot, freshness check, quality
 * recording, or provider call. It says which owner rules the answer carries: its caller puts
 * `everyReply` at the answer's end.
 */
export async function prepareTerminalBaseContext(
  root: string,
  remainingBudgetDeadline = performance.now() + TERMINAL_HOOK_BUDGET_MS,
  checkoutRoot: string = root,
  everyReply: Promise<LoadedEveryReplyEnding | null> = Promise.resolve(null),
): Promise<string[]> {
  const [{ lines }, ending] = await Promise.all([
    prepareTerminalBaseParts(root, remainingBudgetDeadline, checkoutRoot),
    everyReply,
  ]);
  const [pointer, ...rest] = lines;
  return [pointer ?? TERMINAL_AGENTS_POINTER, fallbackOwnerRulesLine(ending), ...rest];
}

/** Said when the base block shows only the headline; the restored working state replaces it (ADR-0726). */
export const WORKSTREAM_NOT_INSPECTED =
  "Workstream freshness was not inspected; next actions, blockers, decisions, and approvals are not presented as current.";

/**
 * The base lines. `abandoned` says a read reached the deadline: its work may still be running,
 * and `reads` resolves once every read this started has ended. `complete` says every read finished
 * in time; a workstream that cannot be verified is a finished read whose problem the lines name.
 * `failures` names each read that did not finish, for a start to say.
 * The policy and store come from the repository at `root`; the workstream is the one
 * `checkoutRoot`'s branch continues, which a linked worktree passes. No owner rule is read here:
 * knowledge delivery brings them (ADR-0687, ADR-0719).
 */
export async function prepareTerminalBaseParts(
  root: string,
  remainingBudgetDeadline: number,
  checkoutRoot: string = root,
): Promise<{
  lines: string[];
  abandoned: boolean;
  complete: boolean;
  failures: TerminalStartFailure[];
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
        return await inspectRecordedWorkstream(storage, checkoutRoot);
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
  const failures = [
    ...(publication.status === "rejected"
      ? [terminalStartFailure("policy", publication.reason)]
      : []),
    ...(workstream.status === "rejected"
      ? [terminalStartFailure("workstream", workstream.reason)]
      : []),
  ];
  const reads = Promise.allSettled(started).then(() => undefined);
  const lines = [TERMINAL_AGENTS_POINTER];
  if (publication.status === "fulfilled") lines.push(publication.value);
  const { snapshot, problem } =
    workstream.status === "fulfilled" ? workstream.value : { snapshot: null, problem: null };
  if (problem !== null) lines.push(`${problem.code}: ${WORKSTREAM_UNVERIFIED} ${problem.message}`);
  if (snapshot !== null)
    lines.push(
      `Lervo workstream: ${capContextBytes(snapshot.title, 200)} (revision ${snapshot.revision}).`,
      WORKSTREAM_NOT_INSPECTED,
      "If this turn changes repository-authored bytes, record the next bounded revision with `lervo workstream update --actor agent --provider <current-provider> --patch <json> --apply-now`; never ask the user to run bookkeeping.",
    );
  return { lines, abandoned, complete, failures, reads };
}
