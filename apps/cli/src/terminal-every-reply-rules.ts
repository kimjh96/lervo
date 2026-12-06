// ADR-0728: the owner rules placed in `every_reply` end each prompt answer and each pre-tool
// answer, after all other Lervo context, in every session whether or not its launch carried a
// session block. They come from the same built set the part handlers of ADR-0719 read, so a hook
// never carries part of them: a set that cannot be read or built ends the answer with nothing.
import { everyReplyEnding } from "@lervo/repository-knowledge";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  loadRepositoryRuleSet,
  type RepositoryRuleSetPorts,
} from "./terminal-repository-rule-set.js";

/** How long reading the endings may take; the set is one file read on the usual path. */
export const EVERY_REPLY_ENDING_BUDGET_MS = 1500;

/**
 * The text that ends an answer of `hook` in the checkout at `executionRoot`, or null when no rule
 * is placed in `every_reply` or the set could not be read in time. Never throws.
 */
export function everyReplyEndingFor(
  input: { evidenceRoot: string; executionRoot: string; hook: string; now: Date },
  ports?: RepositoryRuleSetPorts,
): Promise<string | null> {
  return withinTerminalDeadline(
    performance.now() + EVERY_REPLY_ENDING_BUDGET_MS,
    "every_reply_rules",
    async () => {
      const { set } = await loadRepositoryRuleSet(input, ports);
      return set === null ? null : everyReplyEnding(set);
    },
  ).catch(() => null);
}

/** The endings for a hook in the checkout at `workingDirectory`, or null. Never throws. */
export function everyReplyEndingAt(
  workingDirectory: string,
  hook: string,
  now: Date,
): Promise<string | null> {
  return resolveTerminalRoots(workingDirectory).then(
    ({ evidenceRoot, executionRoot }) =>
      everyReplyEndingFor({ evidenceRoot, executionRoot, hook, now }),
    () => null,
  );
}

/** `text` with the ending after it, or `text` alone when there is none. */
export function endedWithEveryReplyRules(text: string, ending: string | null): string {
  if (ending === null) return text;
  return text === "" ? ending : `${text}\n\n${ending}`;
}
